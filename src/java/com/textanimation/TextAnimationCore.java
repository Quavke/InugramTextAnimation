package com.textanimation;

import android.graphics.Canvas;
import android.os.Handler;
import android.os.Looper;
import android.widget.EditText;

import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.WeakHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

import de.robv.android.xposed.XC_MethodHook;
import de.robv.android.xposed.XposedBridge;

public final class TextAnimationCore {
    public static final int BRIDGE_API = 1;
    public static final int VERSION_CODE = 2;
    public static final String VERSION_NAME = "1.1 [reborn]";
    private static final long TIMEOUT_MS = 3000L;

    private static TextAnimationCore instance;

    final Clusters clusters = new Clusters();
    Config config = Config.DEFAULT;
    private final List<XC_MethodHook.Unhook> hooks = new ArrayList<>();
    private final WeakHashMap<EditText, Input> inputs = new WeakHashMap<>();
    final Telegram telegram;

    private TextAnimationCore(Telegram telegram) {
        this.telegram = telegram;
    }

    public static void startBridge() {
        onMain(() -> {
            if (instance != null) {
                return;
            }
            TextAnimationCore core = new TextAnimationCore(new Telegram());
            core.install();
            instance = core;
            Logs.info("started " + VERSION_NAME);
        });
    }

    public static void updateSettingsBridge(String json) {
        Config parsed = Config.parse(json);
        onMain(() -> {
            if (instance != null) {
                instance.apply(parsed);
            }
        });
    }

    public static void onUnloadBridge() {
        onMain(() -> {
            TextAnimationCore core = instance;
            instance = null;
            if (core != null) {
                core.uninstall();
                Logs.info("stopped");
            }
        });
    }

    Input input(EditText editText) {
        Input existing = inputs.get(editText);
        if (existing == null) {
            existing = new Input(this, editText);
            inputs.put(editText, existing);
        }
        return existing;
    }

    private void install() {
        try {
            hooks.add(XposedBridge.hookMethod(telegram.onDraw, new DrawHook()));
            if (telegram.allowCursor != null) {
                hooks.add(XposedBridge.hookMethod(telegram.allowCursor, new CursorHook()));
            }
            for (Method send : telegram.sends) {
                hooks.add(XposedBridge.hookMethod(send, new SendHook()));
            }
        } catch (Throwable t) {
            uninstall();
            throw new IllegalStateException("hook install failed", t);
        }
    }

    private void uninstall() {
        for (XC_MethodHook.Unhook unhook : hooks) {
            try {
                unhook.unhook();
            } catch (Throwable t) {
                Logs.error("unhook", t);
            }
        }
        hooks.clear();
        for (Map.Entry<EditText, Input> entry : new ArrayList<>(inputs.entrySet())) {
            EditText editText = entry.getKey();
            if (editText == null) {
                continue;
            }
            try {
                entry.getValue().dispose(editText);
            } catch (Throwable t) {
                Logs.error("dispose", t);
            }
        }
        inputs.clear();
    }

    private void apply(Config config) {
        this.config = config;
        for (Map.Entry<EditText, Input> entry : new ArrayList<>(inputs.entrySet())) {
            EditText editText = entry.getKey();
            if (editText != null) {
                entry.getValue().refresh(editText);
            }
        }
    }

    private static void onMain(Task task) {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            execute(task);
            return;
        }
        CountDownLatch latch = new CountDownLatch(1);
        AtomicReference<Throwable> error = new AtomicReference<>();
        new Handler(Looper.getMainLooper()).post(() -> {
            try {
                execute(task);
            } catch (Throwable t) {
                error.set(t);
            } finally {
                latch.countDown();
            }
        });
        try {
            if (!latch.await(TIMEOUT_MS, TimeUnit.MILLISECONDS)) {
                throw new IllegalStateException("main thread timeout");
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(e);
        }
        Throwable thrown = error.get();
        if (thrown instanceof RuntimeException) {
            throw (RuntimeException) thrown;
        }
        if (thrown != null) {
            throw new IllegalStateException(thrown);
        }
    }

    private static void execute(Task task) {
        try {
            task.run();
        } catch (RuntimeException e) {
            throw e;
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private interface Task {
        void run() throws Exception;
    }

    private final class DrawHook extends XC_MethodHook {
        @Override
        protected void beforeHookedMethod(MethodHookParam param) {
            if (!(param.thisObject instanceof EditText) || !(param.args[0] instanceof Canvas)) {
                return;
            }
            EditText editText = (EditText) param.thisObject;
            try {
                input(editText).before(editText, (Canvas) param.args[0]);
            } catch (Throwable t) {
                Logs.error("before draw", t);
            }
        }

        @Override
        protected void afterHookedMethod(MethodHookParam param) {
            Input input = inputs.get(param.thisObject);
            if (input == null || !(param.args[0] instanceof Canvas)) {
                return;
            }
            try {
                input.after((EditText) param.thisObject, (Canvas) param.args[0]);
            } catch (Throwable t) {
                Logs.error("after draw", t);
                input.fail();
            }
        }
    }

    private final class CursorHook extends XC_MethodHook {
        @Override
        protected void beforeHookedMethod(MethodHookParam param) {
            Input input = inputs.get(param.thisObject);
            if (input != null && input.owns() && param.args[0] instanceof Boolean) {
                input.want(((Boolean) param.args[0]).booleanValue());
                param.args[0] = Boolean.FALSE;
            }
        }
    }

    private final class SendHook extends XC_MethodHook {
        @Override
        protected void beforeHookedMethod(MethodHookParam param) {
            try {
                EditText editText = telegram.field(param.thisObject);
                if (editText != null) {
                    input(editText).arm(telegram.target(param.thisObject));
                }
            } catch (Throwable t) {
                Logs.error("send", t);
            }
        }
    }
}
