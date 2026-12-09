package com.textanimation;

import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.CornerPathEffect;
import android.graphics.Paint;
import android.graphics.Path;
import android.text.Layout;
import android.widget.EditText;

final class Selection {
    private static final float CRAWL = 0.35f;
    private static final int FALLBACK = 1297392091;
    private static final float FOLLOW = 0.24f;
    private static final float INSET = 0.1f;
    private static final float RADIUS_DP = 6.0f;
    private static final float SETTLE = 0.01f;
    private static final float SOLID = 0.85f;
    private static final float SPREAD = 1.5f;
    private static final float STEM_DP = 3.0f;

    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Path path = new Path();
    private final Path piece = new Path();
    private final float[] hsv = new float[3];
    private CornerPathEffect corners;
    private float rounding;
    private float from = Float.NaN;
    private float to;
    private int rest = -1;
    private long frame;
    private int highlight;
    private boolean owned;
    private int line;

    Selection() {
    }

    void own(EditText editText) {
        int color = editText.getHighlightColor();
        if (color != 0) {
            highlight = color;
            editText.setHighlightColor(0);
        }
        owned = true;
    }

    void release(EditText editText) {
        if (!owned) {
            return;
        }
        owned = false;
        reset();
        if (highlight != 0 && editText.getHighlightColor() == 0) {
            editText.setHighlightColor(highlight);
        }
    }

    boolean shown() {
        return !Float.isNaN(from);
    }

    void reset() {
        from = Float.NaN;
        frame = 0L;
    }

    long draw(EditText editText, Canvas canvas, Config config, int accent, boolean focused, long now) {
        Layout layout = editText.getLayout();
        CharSequence text = editText.getText();
        int length = text.length();
        int start = editText.getSelectionStart();
        int end = editText.getSelectionEnd();
        if (layout == null || !focused || start < 0 || end < 0) {
            reset();
            return -1L;
        }
        int min = Math.min(Math.min(start, end), length);
        int max = Math.min(Math.max(start, end), length);
        if (Float.isNaN(from)) {
            if (min == max) {
                rest = min;
                return -1L;
            }
            float seed = (rest >= min - 1 && rest <= max + 1) ? (float) rest : (min + max) / 2.0f;
            float clamped = Math.max(0.0f, Math.min((float) length, seed));
            from = clamped;
            to = clamped;
            frame = 0L;
        }

        float dt = frame == 0L ? 16.0f : Math.min(50.0f, (float) (now - frame));
        frame = now;
        float follow = 1.0f - (float) Math.pow(1.0f - FOLLOW, dt / 16.0f);
        float crawl = (dt * CRAWL) / 16.0f;
        from = approach(Math.min(from, (float) length), (float) min, follow, crawl);
        to = approach(Math.min(to, (float) length), (float) max, follow, crawl);

        if (min == max && from == (float) min && to == (float) max) {
            reset();
            rest = min;
            return -1L;
        }

        shape(editText, layout, text);
        if (!path.isEmpty()) {
            float density = editText.getResources().getDisplayMetrics().density;
            float spread = Motion.clamp((to - from) / SPREAD);
            int color = config.tint == 2 ? Caret.rainbow(accent, now, hsv) : accent;
            int baseHighlight = highlight != 0 ? highlight : FALLBACK;
            float alpha = Color.alpha(baseHighlight) + (255.0f * SOLID - Color.alpha(baseHighlight)) * (1.0f - spread);
            float radius = density * RADIUS_DP;
            if (corners == null || radius != rounding) {
                corners = new CornerPathEffect(radius);
                rounding = radius;
            }
            paint.setColor(color);
            paint.setAlpha(Math.max(0, Math.min(255, Math.round((alpha * Color.alpha(color)) / 255.0f))));
            paint.setPathEffect(corners);
            canvas.drawPath(path, paint);
        }

        if (from == (float) min && to == (float) max) {
            return config.tint == 2 ? 50L : -1L;
        }
        return 0L;
    }

    private void shape(EditText editText, Layout layout, CharSequence text) {
        path.reset();
        float padLeft = editText.getCompoundPaddingLeft();
        int padTop = editText.getTotalPaddingTop();
        float startX = spot(editText, layout, text, from);
        int startLine = line;
        float endX = spot(editText, layout, text, to);
        int endLine = line;
        int scrollY = editText.getScrollY();
        int first = Math.max(startLine, layout.getLineForVertical(scrollY - padTop));
        int last = Math.min(endLine, layout.getLineForVertical(scrollY + editText.getHeight() - padTop));
        float stem = editText.getResources().getDisplayMetrics().density * STEM_DP;
        float space = editText.getPaint().measureText(" ");
        float spread = Motion.clamp((to - from) / SPREAD);

        for (int i = first; i <= last; i++) {
            float top = layout.getLineTop(i) + padTop;
            float bottom = layout.getLineBottom(i) + padTop;
            float inset = (bottom - top) * INSET * (1.0f - spread);
            boolean rtl = layout.getParagraphDirection(i) == -1;
            float left = layout.getLineLeft(i);
            float right = layout.getLineRight(i);

            if (startLine == endLine) {
                left = Math.min(startX, endX);
                right = Math.max(startX, endX);
            } else if (i == startLine) {
                if (rtl) {
                    right = startX;
                } else {
                    left = startX;
                }
            } else if (i == endLine) {
                if (rtl) {
                    left = endX;
                } else {
                    right = endX;
                }
            }

            if (i != endLine && right - left < space) {
                if (rtl) {
                    left = right - space;
                } else {
                    right = left + space;
                }
            }

            if (right - left < stem) {
                float center = (left + right) / 2.0f;
                float half = stem / 2.0f;
                left = center - half;
                right = center + half;
            }

            piece.reset();
            piece.addRect(
                padLeft + left,
                (top + inset) - (i > startLine ? 0.5f : 0.0f),
                padLeft + right,
                (bottom - inset) + (i < endLine ? 0.5f : 0.0f),
                Path.Direction.CW
            );
            path.op(piece, Path.Op.UNION);
        }
    }

    private float spot(EditText editText, Layout layout, CharSequence text, float pos) {
        int len = text.length();
        int index = Math.max(0, Math.min(len, (int) pos));
        if (index > 0 && index < len && Character.isLowSurrogate(text.charAt(index))) {
            index--;
        }
        line = layout.getLineForOffset(index);
        float base = layout.getPrimaryHorizontal(index);
        float frac = pos - index;
        if (frac <= 0.0f || index >= len) {
            return base;
        }
        int next = Math.min(len, index + Character.charCount(Character.codePointAt(text, index)));
        float end;
        if (layout.getLineForOffset(next) == line) {
            end = layout.getPrimaryHorizontal(next);
        } else {
            float width = editText.getPaint().measureText(text, index, next);
            end = layout.isRtlCharAt(index) ? base - width : base + width;
        }
        return base + (end - base) * Math.min(1.0f, frac / (next - index));
    }

    private static float approach(float current, float target, float factor, float minStep) {
        float diff = target - current;
        float step = Math.max(Math.abs(diff) * factor, minStep);
        if (Math.abs(diff) <= Math.max(step, SETTLE)) {
            return target;
        }
        return current + Math.signum(diff) * step;
    }
}
