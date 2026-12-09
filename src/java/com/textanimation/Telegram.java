package com.textanimation;

import android.content.res.ColorStateList;
import android.graphics.Canvas;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.ShapeDrawable;
import android.os.Build;
import android.view.View;
import android.widget.EditText;

import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.List;

final class Telegram {
    private static final int CARET_COLOR = -11230757;

    final List<Method> sends = new ArrayList<>();
    final Method onDraw;
    final Method allowCursor;
    final Field allowCursorField;

    private final Field shape;
    private final Field gradient;
    private final Method themeColor;
    private final int accentKey;
    private final Field provider;
    private final Field message;
    private final Field button;
    private final Field container;
    private final int[] location = new int[2];
    private boolean accentBroken;

    Telegram() throws ClassNotFoundException, NoSuchMethodException {
        Class<?> editText = Class.forName("org.telegram.ui.Components.EditTextBoldCursor");
        Method onDraw = editText.getDeclaredMethod("onDraw", Canvas.class);
        this.onDraw = onDraw;
        onDraw.setAccessible(true);

        Method allowCursor = method(editText, "setAllowDrawCursor", boolean.class);
        Field allowCursorField = field(editText, "allowDrawCursor");
        boolean validCursor = allowCursor != null && allowCursorField != null && allowCursorField.getType() == boolean.class;
        this.allowCursor = validCursor ? allowCursor : null;
        this.allowCursorField = validCursor ? allowCursorField : null;

        this.shape = field(editText, "cursorDrawable");
        this.gradient = field(editText, "gradientDrawable");

        Class<?> theme = find("org.telegram.ui.ActionBar.Theme");
        Class<?> resourcesProvider = find("org.telegram.ui.ActionBar.Theme$ResourcesProvider");
        this.themeColor = (theme == null || resourcesProvider == null) ? null : method(theme, "getColor", int.class, resourcesProvider);
        this.accentKey = constant(field(theme, "key_chat_messagePanelSend"));

        Class<?> caption = find("org.telegram.ui.Components.EditTextCaption");
        this.provider = field(caption, "resourcesProvider");

        Class<?> enterView = find("org.telegram.ui.Components.ChatActivityEnterView");
        Field message = field(enterView, "messageEditText");
        this.message = message;
        this.button = field(enterView, "sendButton");
        this.container = field(enterView, "sendButtonContainer");

        if (enterView != null && message != null) {
            for (Method m : enterView.getDeclaredMethods()) {
                String name = m.getName();
                if (name.equals("sendMessageInternal") || (name.equals("sendMessage") && m.getParameterTypes().length == 0)) {
                    m.setAccessible(true);
                    this.sends.add(m);
                }
            }
        }
    }

    EditText field(Object enterView) throws IllegalAccessException {
        Object value = message.get(enterView);
        return value instanceof EditText ? (EditText) value : null;
    }

    float[] target(Object enterView) throws IllegalAccessException {
        View view = shown(button, enterView);
        if (view == null) {
            view = shown(container, enterView);
        }
        if (view == null) {
            return null;
        }
        view.getLocationInWindow(location);
        return new float[]{
            location[0] + view.getWidth() / 2.0f,
            location[1] + view.getHeight() / 2.0f
        };
    }

    int caretColor(EditText editText) {
        try {
            Object g = gradient == null ? null : gradient.get(editText);
            if (g instanceof GradientDrawable && Build.VERSION.SDK_INT >= 24) {
                ColorStateList color = ((GradientDrawable) g).getColor();
                return color != null ? color.getDefaultColor() : CARET_COLOR;
            }
            Object s = shape == null ? null : shape.get(editText);
            if (s instanceof ShapeDrawable) {
                return ((ShapeDrawable) s).getPaint().getColor();
            }
        } catch (IllegalAccessException e) {
            Logs.error("caret color", e);
        }
        return CARET_COLOR;
    }

    int accent(EditText editText) {
        if (accentBroken || themeColor == null || accentKey < 0) {
            return caretColor(editText);
        }
        try {
            Object resProvider = (provider != null && provider.getDeclaringClass().isInstance(editText))
                ? provider.get(editText)
                : null;
            return ((Integer) themeColor.invoke(null, accentKey, resProvider)).intValue();
        } catch (ReflectiveOperationException | RuntimeException e) {
            accentBroken = true;
            Logs.error("accent color", e);
            return caretColor(editText);
        }
    }

    private static View shown(Field field, Object host) throws IllegalAccessException {
        Object value = field == null ? null : field.get(host);
        if (!(value instanceof View)) {
            return null;
        }
        View view = (View) value;
        if (view.isShown() && view.getWidth() > 0 && view.getHeight() > 0) {
            return view;
        }
        return null;
    }

    private static int constant(Field field) {
        if (field == null) {
            return -1;
        }
        try {
            return field.getInt(null);
        } catch (IllegalAccessException | RuntimeException e) {
            Logs.error("constant " + field.getName(), e);
            return -1;
        }
    }

    private static Class<?> find(String name) {
        try {
            return Class.forName(name);
        } catch (ClassNotFoundException e) {
            Logs.error("class " + name, e);
            return null;
        }
    }

    private static Field field(Class<?> owner, String name) {
        if (owner == null) {
            return null;
        }
        try {
            Field field = owner.getDeclaredField(name);
            field.setAccessible(true);
            return field;
        } catch (NoSuchFieldException e) {
            Logs.error("field " + name, e);
            return null;
        }
    }

    private static Method method(Class<?> owner, String name, Class<?>... params) {
        try {
            Method method = owner.getDeclaredMethod(name, params);
            method.setAccessible(true);
            return method;
        } catch (NoSuchMethodException e) {
            Logs.error("method " + name, e);
            return null;
        }
    }
}
