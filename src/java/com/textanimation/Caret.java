package com.textanimation;

import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.RectF;
import android.text.Layout;
import android.widget.EditText;

final class Caret {
    static final long HUE_STEP = 50L;
    static final long IDLE = -1L;
    static final long NEXT_FRAME = 0L;

    private static final long BLINK_FADE = 200L;
    private static final long BLINK_PERIOD = 1000L;
    private static final float BLOCK_ALPHA = 0.38f;
    private static final float BOLD_DP = 5.0f;
    private static final long DIVE_MS = 340L;
    private static final float GATHER = 0.3f;
    private static final long HOP_MS = 480L;
    private static final long JUMP_MS = 260L;
    private static final float LINE_DP = 2.5f;
    private static final long PULSE_MS = 190L;
    private static final long RAINBOW_MS = 4000L;
    private static final float SQUASH = 0.3f;
    private static final float STRETCH_DP = 15.0f;
    private static final long STRETCH_MS = 420L;
    private static final float THIN_DP = 1.5f;
    private static final int TRAIL = 14;
    private static final float TRAIL_ALPHA = 0.45f;
    private static final long TRAIL_MS = 220L;
    private static final float WIDTH_DP = 3.0f;

    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final RectF rect = new RectF();
    private final RectF echo = new RectF();
    private final float[] hsv = new float[3];
    private final float[] marks = new float[TRAIL * 5];
    private final long[] times = new long[TRAIL];
    private final int[] colors = new int[TRAIL];

    private long anchor;
    private float cell = Float.NaN;
    private float x = Float.NaN;
    private float y;
    private float motion;
    private long frame;
    private int offset = -1;
    private int jumpOffset = -1;
    private long jumpTime;
    private long diveTime;
    private long pulseTime;
    private long stretchTime;
    private float boost;
    private boolean focused;
    private int head;
    private int size;

    void reset() {
        x = Float.NaN;
        motion = 0.0f;
        frame = 0L;
        offset = -1;
        jumpOffset = -1;
        jumpTime = 0L;
        diveTime = 0L;
        pulseTime = 0L;
        stretchTime = 0L;
        boost = 0.0f;
        focused = false;
        size = 0;
        cell = Float.NaN;
    }

    void typed(CharSequence text, int start, int end, long now) {
        boolean jumped = false;
        boolean dived = false;
        for (int i = start; i < end && !(jumped && dived); i++) {
            char c = text.charAt(i);
            if (c == ' ' && !jumped) {
                jumpOffset = i;
                jumpTime = now;
                jumped = true;
            } else if (c == '\n' && !dived) {
                diveTime = now;
                dived = true;
            }
        }
    }

    void erased(long now) {
        pulseTime = now;
    }

    void wake(long now) {
        anchor = now;
    }

    long draw(EditText view, Canvas canvas, Config config, int color, boolean focused, long now) {
        if (!focused) {
            if (this.focused) {
                reset();
            }
            return IDLE;
        }
        if (!this.focused) {
            this.focused = true;
            anchor = now;
        }

        Layout layout = view.getLayout();
        CharSequence text = view.getText();
        int sel = view.getSelectionStart();
        if (layout == null || sel < 0 || sel != view.getSelectionEnd()) {
            return IDLE;
        }

        int pos = Math.min(sel, text.length());
        if (pos != offset) {
            int delta = Math.abs(pos - offset);
            if (offset >= 0 && delta > 2) {
                boost = Math.min(1.0f, delta / 18.0f);
                stretchTime = now;
            }
            offset = pos;
            anchor = now;
        }

        float padLeft = view.getCompoundPaddingLeft();
        float padTop = view.getTotalPaddingTop();
        int line = layout.getLineForOffset(pos);
        float targetX = padLeft + layout.getPrimaryHorizontal(pos);
        float lineTop = padTop + layout.getLineTop(line);
        float lineBottom = padTop + layout.getLineBottom(line);
        float targetY = (lineTop + lineBottom) / 2.0f;
        float lineHeight = Math.max(1.0f, lineBottom - lineTop);

        float dt = frame == 0L ? 16.0f : Math.min(50.0f, (float) (now - frame));
        frame = now;
        float lerp = Math.min(1.0f, (config.caretSpeed / 100.0f) * dt / 16.0f);
        if (Float.isNaN(x)) {
            x = targetX;
            y = targetY;
        } else {
            x += (targetX - x) * lerp;
            y += (targetY - y) * lerp;
        }

        float dx = targetX - x;
        float dy = targetY - y;
        float dist = (float) Math.hypot(dx, dy);
        motion += (dist - motion) * Math.min(1.0f, dt * 0.32f / 16.0f);

        float density = view.getResources().getDisplayMetrics().density;
        boolean blockShape = config.shape == Config.SHAPE_BLOCK || config.shape == Config.SHAPE_UNDERLINE;
        float width = thickness(config.shape) * density;
        float stretchMax = density * STRETCH_DP;
        int dir = (pos < text.length() && layout.isRtlCharAt(pos)) ? -1 : 1;
        if (blockShape) {
            float measured = measure(view, layout, text, pos, line);
            cell = Float.isNaN(cell) ? measured : cell + (measured - cell) * lerp;
        }

        float cx = x;
        float cy = y;
        boolean hopping = config.liquid
                && config.shape == Config.SHAPE_UNDERLINE
                && jumpTime != 0L
                && jumpOffset >= 0
                && jumpOffset <= text.length()
                && layout.getLineForOffset(jumpOffset) == line;

        float jump = 0.0f;
        float dive = 0.0f;
        float pulse = 0.0f;
        float stretch = 0.0f;
        if (config.liquid) {
            if (!hopping && jumpOffset >= 0 && jumpOffset <= text.length()) {
                jump = wave(jumpTime, JUMP_MS, now);
            }
            dive = wave(diveTime, DIVE_MS, now);
            pulse = wave(pulseTime, PULSE_MS, now);
            stretch = wave(stretchTime, STRETCH_MS, now) * boost;
            if (jump > 0.0f) {
                int jumpLine = layout.getLineForOffset(jumpOffset);
                float jumpBottom = padTop + layout.getLineBottom(jumpLine);
                float jumpHeight = jumpBottom - padTop - layout.getLineTop(jumpLine);
                float jumpX = padLeft + layout.getPrimaryHorizontal(jumpOffset);
                cx += (jumpX - cx) * jump;
                cy += (jumpBottom - jumpHeight * 0.08f - cy) * jump;
            }
            cy += lineHeight * 0.28f * dive;
        }

        float flow = config.liquid ? Math.min(1.0f, motion / Math.max(width, stretchMax)) : 0.0f;
        float tail = config.liquid
                ? Math.min(
                        stretchMax * (1.0f + stretch * 0.7f),
                        motion * (0.46f + stretch * 0.28f) + width * (1.4f * jump + 1.8f * stretch))
                : 0.0f;

        float baseW = blockShape ? cell : width;
        float w = baseW * Math.max(0.55f,
                1.0f + 0.22f * flow + 0.28f * jump + 0.1f * dive + 0.14f * stretch - 0.34f * pulse);
        float drawX = blockShape ? cx + dir * w / 2.0f : cx;

        float moveDir = Math.abs(dx) > 0.1f ? Math.signum(dx) : (targetX >= cx ? 1.0f : -1.0f);
        float halfW = w / 2.0f;
        float left = drawX - halfW - (moveDir < 0.0f ? tail : 0.0f);
        float right = drawX + halfW + (moveDir >= 0.0f ? tail : 0.0f);

        float squash = (0.18f * flow + 0.08f + 0.1f * jump + 0.08f * dive + 0.14f * pulse) * lineHeight;
        float yShift = (cy - targetY) * 0.12f;
        float top;
        float bottom;
        float radius;
        if (config.shape == Config.SHAPE_UNDERLINE) {
            float barH = density * LINE_DP;
            bottom = lineBottom - lineHeight * 0.08f + yShift;
            top = bottom - barH;
            radius = barH;
        } else {
            top = lineTop + squash + yShift;
            bottom = lineBottom - squash + yShift;
            radius = blockShape ? Math.min(w, bottom - top) * 0.18f : w;
        }

        if (hopping) {
            float t = Motion.clamp((float) (now - jumpTime) / (float) HOP_MS);
            float span = Math.min(
                    Math.abs(targetX - padLeft - layout.getPrimaryHorizontal(jumpOffset)),
                    cell * 3.0f);
            float reach = cell * 0.7f;
            float leftOff;
            float rightOff;
            if (t < GATHER) {
                float e = Easing.smooth(t / GATHER);
                leftOff = -span + reach * e;
                rightOff = cell - span;
            } else {
                float e = Easing.spring((t - GATHER) / (1.0f - GATHER));
                leftOff = (reach - span) * (1.0f - e);
                rightOff = (cell - span) + span * e;
            }
            float baseH = density * LINE_DP;
            float barH = baseH * Math.max(0.7f,
                    Math.min(1.9f, (float) Math.sqrt(cell / Math.max(1.0f, rightOff - leftOff))));
            float a = targetX + leftOff * dir;
            float b = targetX + rightOff * dir;
            left = Math.min(a, b);
            right = Math.max(a, b);
            bottom = (lineBottom - lineHeight * 0.08f) + (barH - baseH) / 2.0f;
            top = bottom - barH;
            radius = barH / 2.0f;
        } else if (jump > 0.0f) {
            float dia = Math.max(width * 2.7f, lineHeight * 0.36f);
            float r = dia / 2.0f;
            left += (drawX - r - left) * jump;
            right += (drawX + r - right) * jump;
            top += (cy - dia - top) * jump;
            bottom += (cy - bottom) * jump;
            radius += (r - radius) * jump;
        }

        rect.set(left, top, right, bottom);

        int drawColor = config.tint == Config.TINT_RAINBOW ? rainbow(color, now, hsv) : color;
        float baseAlpha = config.shape == Config.SHAPE_BLOCK ? BLOCK_ALPHA : 1.0f;
        boolean moving = hopping || dist > 0.5f || motion > 0.35f
                || jump > 0.001f || dive > 0.001f || pulse > 0.001f || stretch > 0.001f;
        boolean canBlink = config.blink && view.hasWindowFocus();
        float alpha = (canBlink && !moving) ? blink(now) : hold(now);

        boolean hasEchoes;
        if (config.trail) {
            hasEchoes = echoes(canvas, baseAlpha, now);
        } else {
            size = 0;
            hasEchoes = false;
        }

        if (alpha > 0.004f) {
            paint.setColor(drawColor);
            paint.setAlpha(Math.round(alpha * baseAlpha * Color.alpha(drawColor)));
            canvas.drawRoundRect(rect, radius, radius, paint);
        }

        if (config.trail && moving) {
            remember(drawColor, radius, now);
            hasEchoes = true;
        }

        expire(now, hopping ? HOP_MS : JUMP_MS);
        boolean animating = Math.abs(dx) > 0.5f || Math.abs(dy) > 0.5f || motion > 0.2f || hasEchoes
                || jumpTime != 0L || diveTime != 0L || pulseTime != 0L || stretchTime != 0L;
        if (animating) {
            return NEXT_FRAME;
        }

        long wait = canBlink ? untilFade(now) : IDLE;
        if (config.tint == Config.TINT_RAINBOW) {
            return wait == IDLE ? HUE_STEP : Math.min(wait, HUE_STEP);
        }
        return wait;
    }

    private static float thickness(int shape) {
        switch (shape) {
            case Config.SHAPE_THIN:
                return THIN_DP;
            case Config.SHAPE_BOLD:
                return BOLD_DP;
            default:
                return WIDTH_DP;
        }
    }

    private static float measure(EditText view, Layout layout, CharSequence text, int offset, int line) {
        float fallback = view.getPaint().measureText("o");
        if (offset >= text.length() || text.charAt(offset) == '\n') {
            return fallback;
        }
        int next = Math.min(text.length(), offset + Character.charCount(Character.codePointAt(text, offset)));
        float width = layout.getLineForOffset(next) == line
                ? Math.abs(layout.getPrimaryHorizontal(next) - layout.getPrimaryHorizontal(offset))
                : view.getPaint().measureText(text, offset, next);
        if (width > 0.0f) {
            return Math.max(fallback * 0.5f, width);
        }
        return fallback;
    }

    static int rainbow(int color, long now, float[] hsv) {
        Color.colorToHSV(color, hsv);
        hsv[0] = (now % RAINBOW_MS) * 360.0f / (float) RAINBOW_MS;
        hsv[1] = Math.max(0.6f, hsv[1]);
        hsv[2] = Math.max(0.8f, hsv[2]);
        return Color.HSVToColor(Color.alpha(color), hsv);
    }

    private void remember(int color, float radius, long now) {
        int prev = (head + TRAIL - 1) % TRAIL;
        if (size > 0 && now - times[prev] < 12L) {
            return;
        }
        int base = head * 5;
        marks[base] = rect.left;
        marks[base + 1] = rect.top;
        marks[base + 2] = rect.right;
        marks[base + 3] = rect.bottom;
        marks[base + 4] = radius;
        times[head] = now;
        colors[head] = color;
        head = (head + 1) % TRAIL;
        size = Math.min(TRAIL, size + 1);
    }

    private boolean echoes(Canvas canvas, float alphaScale, long now) {
        boolean drawn = false;
        for (int i = 0; i < size; i++) {
            int idx = (head + TRAIL - 1 - i) % TRAIL;
            long age = now - times[idx];
            if (age >= TRAIL_MS) {
                size = i;
                break;
            }
            float life = 1.0f - (float) age / (float) TRAIL_MS;
            int color = colors[idx];
            int alpha = Math.round(life * life * TRAIL_ALPHA * alphaScale * Color.alpha(color));
            if (alpha <= 0) {
                continue;
            }
            int base = idx * 5;
            float scale = 1.0f - (1.0f - life) * 0.35f;
            float l = marks[base];
            float r = marks[base + 2];
            float cx = (l + r) / 2.0f;
            float t = marks[base + 1];
            float b = marks[base + 3];
            float cy = (t + b) / 2.0f;
            float hw = ((r - l) / 2.0f) * scale;
            float hh = ((b - t) / 2.0f) * scale;
            float rad = marks[base + 4] * scale;
            echo.set(cx - hw, cy - hh, cx + hw, cy + hh);
            paint.setColor(color);
            paint.setAlpha(alpha);
            canvas.drawRoundRect(echo, rad, rad, paint);
            drawn = true;
        }
        return drawn;
    }

    private float hold(long now) {
        anchor = now;
        return 1.0f;
    }

    private float blink(long now) {
        if (now < anchor) {
            return hold(now);
        }
        long phase = (now - anchor) % BLINK_PERIOD;
        long half = BLINK_PERIOD / 2L;
        long hold = half - BLINK_FADE;
        if (phase < hold) {
            return 1.0f;
        }
        if (phase < half) {
            return 1.0f - Easing.smooth((float) (phase - hold) / (float) BLINK_FADE);
        }
        if (phase < half + hold) {
            return 0.0f;
        }
        return Easing.smooth((float) (phase - half - hold) / (float) BLINK_FADE);
    }

    private long untilFade(long now) {
        long elapsed = Math.max(0L, now - anchor);
        long half = BLINK_PERIOD / 2L;
        long hold = half - BLINK_FADE;
        long phase = elapsed % half;
        return phase < hold ? hold - phase : 0L;
    }

    private void expire(long now, long jumpDuration) {
        if (jumpTime != 0L && now - jumpTime >= jumpDuration) {
            jumpTime = 0L;
            jumpOffset = -1;
        }
        if (diveTime != 0L && now - diveTime >= DIVE_MS) {
            diveTime = 0L;
        }
        if (pulseTime != 0L && now - pulseTime >= PULSE_MS) {
            pulseTime = 0L;
        }
        if (stretchTime != 0L && now - stretchTime >= STRETCH_MS) {
            stretchTime = 0L;
            boost = 0.0f;
        }
    }

    private static float wave(long start, long duration, long now) {
        if (start == 0L) {
            return 0.0f;
        }
        float p = (float) (now - start) / (float) duration;
        if (p >= 1.0f) {
            return 0.0f;
        }
        return (float) Math.sin(Math.max(0.0f, p) * Math.PI);
    }
}
