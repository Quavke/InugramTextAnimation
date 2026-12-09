package com.textanimation;

import android.graphics.Canvas;
import android.graphics.LinearGradient;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.Shader;
import android.text.TextPaint;
import android.widget.EditText;

import java.util.ArrayList;

final class Ghosts {
    static final int LIMIT = 160;
    private static final float SOFT = 0.22f;

    private final ArrayList<Ghost> items = new ArrayList<>();
    private final Paint paint = new Paint();
    private final Matrix matrix = new Matrix();
    private LinearGradient gradient;
    private int shade;

    Ghosts() {
    }

    void add(Ghost ghost, boolean still, long now) {
        if (items.size() < LIMIT) {
            ghost.time = now + ghost.delay;
            ghost.still = still;
            items.add(ghost);
        }
    }

    void clear() {
        items.clear();
    }

    boolean draw(EditText editText, Canvas canvas, Config config, long now) {
        if (items.isEmpty()) {
            return false;
        }
        TextPaint textPaint = editText.getPaint();
        paint.set(textPaint);
        int alpha = textPaint.getAlpha();
        float density = editText.getResources().getDisplayMetrics().density;
        float slide = config.slide ? 20.0f * density : 0.0f;
        float blur = config.blur ? density * 3.5f : 0.0f;
        float pivot = textPaint.getTextSize() / 3.0f;
        float soft = textPaint.getTextSize() * SOFT;

        for (int i = items.size() - 1; i >= 0; i--) {
            Ghost ghost = items.get(i);
            if (ghost.wipe > 0L) {
                float progress = (float) (now - ghost.time) / (float) ghost.wipe;
                if (progress >= 1.0f) {
                    items.remove(i);
                } else {
                    int save = canvas.save();
                    int color = textPaint.getColor();
                    erode(canvas, ghost, color, alpha, Math.max(0.0f, progress), soft);
                    canvas.restoreToCount(save);
                }
            } else {
                float progress = (float) (now - ghost.time) / (float) config.duration;
                if (progress >= 1.0f) {
                    items.remove(i);
                } else {
                    float p = Math.max(0.0f, progress);
                    int save = canvas.save();
                    if (ghost.emoji) {
                        emoji(canvas, config, ghost, alpha, p);
                    } else {
                        text(canvas, config, ghost, alpha, ghost.still ? 0.0f : slide, blur, pivot, p);
                    }
                    canvas.restoreToCount(save);
                }
            }
        }
        return !items.isEmpty();
    }

    private void text(Canvas canvas, Config config, Ghost ghost, int alpha, float slide, float blur, float pivot, float progress) {
        float t = 1.0f - progress;
        float eased = Easing.apply(config.easing, t);
        float clamped = Motion.clamp(eased);
        canvas.translate(0.0f, -slide * (1.0f - eased));
        if (!ghost.still) {
            Motion.transform(canvas, config, ghost.x + ghost.width / 2.0f, ghost.baseline - pivot, eased);
        }
        float inv = 1.0f - clamped;
        float radius = blur * inv;
        float factor = t;
        if (radius >= 0.5f) {
            int blurAlpha = (int) (Math.min(1.0f, inv * 2.0f) * t * alpha);
            if (blurAlpha > 4) {
                paint.setAlpha(blurAlpha);
                paint.setMaskFilter(Motion.blur(radius));
                canvas.drawText(ghost.text, ghost.x, ghost.baseline, paint);
                paint.setMaskFilter(null);
            }
            factor *= clamped;
        }
        int textAlpha = (int) (factor * alpha);
        if (textAlpha > 0) {
            paint.setAlpha(textAlpha);
            canvas.drawText(ghost.text, ghost.x, ghost.baseline, paint);
        }
    }

    private void erode(Canvas canvas, Ghost ghost, int color, int alpha, float progress, float soft) {
        float edge = (ghost.x - soft) + (ghost.width + 2.0f * soft) * progress;
        float right = ghost.x + ghost.width + soft;
        paint.setAlpha(alpha);
        if (ghost.emoji) {
            canvas.clipRect(edge, ghost.top, right, ghost.bottom);
            if (ghost.span != null) {
                ghost.span.draw(canvas, ghost.text, 0, ghost.text.length(), ghost.x, (int) ghost.top, (int) ghost.baseline, (int) ghost.bottom, paint);
            } else {
                canvas.drawText(ghost.text, ghost.x, ghost.baseline, paint);
            }
            return;
        }
        int solid = color | 0xff000000;
        if (gradient == null || shade != solid) {
            gradient = new LinearGradient(0.0f, 0.0f, 1.0f, 0.0f, solid & 0xffffff, solid, Shader.TileMode.CLAMP);
            shade = solid;
        }
        matrix.setScale(soft, 1.0f);
        float start = edge - soft;
        matrix.postTranslate(start, 0.0f);
        gradient.setLocalMatrix(matrix);
        canvas.clipRect(start, ghost.top, right, ghost.bottom);
        paint.setShader(gradient);
        canvas.drawText(ghost.text, ghost.x, ghost.baseline, paint);
        paint.setShader(null);
    }

    private void emoji(Canvas canvas, Config config, Ghost ghost, int alpha, float progress) {
        float t = 1.0f - progress;
        int a = (int) (Motion.clamp(t * 2.0f) * alpha);
        if (a <= 0) {
            return;
        }
        if (!ghost.still) {
            float scale = Easing.pop(config.easing, t);
            Motion.pop(canvas, config, ghost.x + ghost.width / 2.0f, (ghost.top + ghost.bottom) / 2.0f, scale, t);
        }
        paint.setAlpha(a);
        if (ghost.span != null) {
            ghost.span.draw(canvas, ghost.text, 0, ghost.text.length(), ghost.x, (int) ghost.top, (int) ghost.baseline, (int) ghost.bottom, paint);
        } else {
            canvas.drawText(ghost.text, ghost.x, ghost.baseline, paint);
        }
    }
}
