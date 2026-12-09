package com.textanimation;

import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PathMeasure;
import android.graphics.RectF;
import android.graphics.Region;
import android.text.TextPaint;
import android.widget.EditText;
import java.util.List;
import java.util.Random;

final class Particles {
    private static final float ABSORB_DP = 14.0f;
    private static final int BUDGET = 260;
    private static final int CONTOURS = 16;
    private static final int DENSE = 3;
    private static final float FRAME_MS = 16.0f;
    private static final float JITTER = 1.5f;
    private static final int LIMIT = 1200;
    private static final float PULL = 0.45f;
    private static final int RIB = -2070630;
    private static final int TRIES = 12;

    private final Particle[] pool = new Particle[LIMIT];
    private final Random random = new Random();
    private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint stroke = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint letter = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Path petal = petal();
    private final Path outline = new Path();
    private final PathMeasure measure = new PathMeasure();
    private final float[] points = new float[72];
    private final Region region = new Region();
    private final Region frame = new Region();
    private final RectF bounds = new RectF();
    private final float[] position = new float[2];
    private final int[] location = new int[2];
    private int count;

    Particles() {
        this.stroke.setStyle(Paint.Style.STROKE);
        this.stroke.setStrokeCap(Paint.Cap.ROUND);
        this.letter.setTextAlign(Paint.Align.CENTER);
    }

    boolean isEmpty() {
        return this.count == 0;
    }

    void clear() {
        for (int i = 0; i < this.count; i++) {
            this.pool[i].text = null;
        }
        this.count = 0;
    }

    boolean burst(EditText editText, Config config, List<Ghost> ghosts, float[] absorb) {
        if (ghosts.isEmpty() || this.count >= LIMIT) {
            return false;
        }
        TextPaint paint = editText.getPaint();
        this.letter.setTypeface(paint.getTypeface());
        editText.getLocationInWindow(this.location);
        float density = editText.getResources().getDisplayMetrics().density;
        float ox = this.location[0] - editText.getScrollX();
        float oy = this.location[1] - editText.getScrollY();
        float left = this.location[0];
        float right = this.location[0] + editText.getWidth();
        float bottom = (this.location[1] + editText.getHeight()) - density;
        float absorbRadius = density * ABSORB_DP;

        float textSize = paint.getTextSize();
        int color = paint.getColor();
        boolean drop = config.style == 4;
        boolean dense = ghosts.get(0).wipe > 0L;
        int budget = absorb != null ? BUDGET : LIMIT - this.count;
        int amount = config.amount;
        if (dense) {
            amount *= DENSE;
        }
        int perGhost = drop ? 1 : Math.max(1, Math.min(amount, budget / ghosts.size()));
        int before = this.count;

        for (int g = 0; g < ghosts.size() && this.count < LIMIT; g++) {
            Ghost ghost = ghosts.get(g);
            int n = Math.min(perGhost, LIMIT - this.count);
            float gw = Math.max(1.0f, ghost.width);
            float top = ghost.baseline - 0.78f * textSize;
            float gh = Math.max(1.0f, textSize * 0.82f);
            float halfW = gw * 0.5f;
            float cx = ghost.x + halfW;
            float cy = top + 0.55f * gh;
            int sampled = drop ? 0 : (dense ? inside(paint, ghost, n) : sample(paint, ghost, n));

            for (int i = 0; i < n; i++) {
                float px;
                float py;
                if (drop) {
                    px = cx;
                    py = ghost.baseline - 0.35f * textSize;
                } else if (i < sampled) {
                    int offset = i * 2;
                    px = this.points[offset];
                    py = this.points[offset + 1];
                } else {
                    px = ghost.x + ((i + 0.5f) * gw) / n + (this.random.nextFloat() - 0.5f) * gw * 0.6f;
                    py = top + this.random.nextFloat() * gh;
                }

                Particle particle = acquire();
                particle.init(this.random, config.style, px + ox, py + oy, color, textSize, ghost.text);
                if (drop) {
                    particle.bound(left, right, bottom);
                } else if (dense) {
                    particle.drift(this.random);
                } else {
                    particle.push((px - cx) / Math.max(1.0f, halfW), (py - cy) / Math.max(1.0f, gh * 0.5f));
                }

                if (dense) {
                    float t = Motion.clamp((px - ghost.x) / gw);
                    particle.hold((ghost.delay + ghost.wipe * t) / FRAME_MS + this.random.nextFloat() * JITTER);
                }
                if (absorb != null) {
                    particle.attract(absorb[0], absorb[1], PULL, absorbRadius);
                }
            }
        }
        return this.count > before;
    }

    void step(long elapsedMs) {
        if (elapsedMs <= 0L) {
            return;
        }
        float dt = Math.max(0.25f, Math.min(3.0f, elapsedMs / FRAME_MS));
        for (int i = this.count - 1; i >= 0; i--) {
            if (!this.pool[i].step(dt)) {
                release(i);
            }
        }
    }

    void draw(Canvas canvas) {
        for (int i = 0; i < this.count; i++) {
            Particle particle = this.pool[i];
            int alpha = Math.round(particle.alpha() * 255.0f);
            if (alpha <= 0) {
                continue;
            }
            switch (particle.style) {
                case 1:
                    snow(canvas, particle, alpha);
                    break;
                case 2:
                    sakura(canvas, particle, alpha);
                    break;
                case 3:
                case 4:
                    letter(canvas, particle, alpha);
                    break;
                default:
                    dust(canvas, particle, alpha);
                    break;
            }
        }
    }

    private Particle acquire() {
        Particle particle = this.pool[this.count];
        if (particle == null) {
            particle = new Particle();
            this.pool[this.count] = particle;
        }
        this.count++;
        return particle;
    }

    private void release(int index) {
        Particle particle = this.pool[index];
        particle.text = null;
        this.count--;
        this.pool[index] = this.pool[this.count];
        this.pool[this.count] = particle;
    }

    private int sample(TextPaint paint, Ghost ghost, int target) {
        this.outline.reset();
        paint.getTextPath(ghost.text, 0, ghost.text.length(), ghost.x, ghost.baseline, this.outline);
        if (this.outline.isEmpty()) {
            return 0;
        }
        this.measure.setPath(this.outline, false);
        float total = 0.0f;
        int contours = 0;
        do {
            total += this.measure.getLength();
            contours++;
        } while (contours < CONTOURS && this.measure.nextContour());
        if (total < 1.0f) {
            return 0;
        }
        this.measure.setPath(this.outline, false);
        contours = 0;
        int placed = 0;
        do {
            float length = this.measure.getLength();
            int share = Math.round((target * length) / total);
            for (int i = 0; i < share && placed < target; i++) {
                put(placed++, this.random.nextFloat() * length);
            }
            contours++;
        } while (placed < target && contours < CONTOURS && this.measure.nextContour());
        if (placed == 0) {
            return 0;
        }
        if (placed < target) {
            this.measure.setPath(this.outline, false);
            float length = this.measure.getLength();
            while (placed < target) {
                put(placed++, this.random.nextFloat() * length);
            }
        }
        return placed;
    }

    private int inside(TextPaint paint, Ghost ghost, int target) {
        this.outline.reset();
        paint.getTextPath(ghost.text, 0, ghost.text.length(), ghost.x, ghost.baseline, this.outline);
        if (this.outline.isEmpty()) {
            return 0;
        }
        this.outline.computeBounds(this.bounds, true);
        this.frame.set(
                (int) Math.floor(this.bounds.left),
                (int) Math.floor(this.bounds.top),
                (int) Math.ceil(this.bounds.right),
                (int) Math.ceil(this.bounds.bottom));
        if (this.frame.isEmpty() || !this.region.setPath(this.outline, this.frame)) {
            return 0;
        }
        int placed = 0;
        for (int tries = 0; placed < target && tries < target * TRIES; tries++) {
            float px = this.bounds.left + this.random.nextFloat() * this.bounds.width();
            float py = this.bounds.top + this.random.nextFloat() * this.bounds.height();
            if (this.region.contains((int) px, (int) py)) {
                int offset = placed * 2;
                this.points[offset] = px;
                this.points[offset + 1] = py;
                placed++;
            }
        }
        return placed;
    }

    private void put(int index, float distance) {
        this.measure.getPosTan(distance, this.position, null);
        int offset = index * 2;
        this.points[offset] = this.position[0];
        this.points[offset + 1] = this.position[1];
    }

    private void dust(Canvas canvas, Particle p, int alpha) {
        alpha = Math.round(alpha * flicker(p));
        float r = Math.max(0.8f, p.size * ((1.0f - p.life) * 0.4f + 0.5f) * 0.5f);
        tint(this.fill, lighten(p.color, 0.3f), 0.32f * alpha);
        canvas.drawCircle(p.x, p.y, 2.0f * r, this.fill);
        tint(this.fill, p.color, 0.88f * alpha);
        canvas.drawCircle(p.x, p.y, r, this.fill);
        if (p.life > 0.5f) {
            tint(this.fill, lighten(p.color, 0.7f), alpha * (p.life - 0.5f) * 1.7f);
            canvas.drawCircle(p.x, p.y, r * 0.45f, this.fill);
        }
    }

    private void snow(Canvas canvas, Particle p, int alpha) {
        float r = Math.max(2.0f, p.size * (p.life * 0.45f + 0.55f));
        int tintColor = lighten(p.color, 0.6f);
        tint(this.fill, tintColor, 0.16f * alpha);
        canvas.drawCircle(p.x, p.y, r * 0.85f, this.fill);
        tint(this.stroke, tintColor, Math.max(32, alpha));
        this.stroke.setStrokeWidth(Math.max(1.0f, 0.13f * r));
        float arm = Math.max(2.0f, 0.5f * r);
        float branch = arm * 0.35f;
        float stem = arm * 0.38f;
        int saved = canvas.save();
        canvas.translate(p.x, p.y);
        canvas.rotate(p.rotation);
        for (int i = 0; i < 3; i++) {
            canvas.rotate(60.0f);
            canvas.drawLine(-arm, 0.0f, arm, 0.0f, this.stroke);
            canvas.drawLine(stem, 0.0f, stem - branch, -branch, this.stroke);
            canvas.drawLine(stem, 0.0f, stem - branch, branch, this.stroke);
        }
        canvas.restoreToCount(saved);
        tint(this.fill, lighten(p.color, 0.85f), alpha * 0.9f);
        canvas.drawCircle(p.x, p.y, Math.max(1.0f, r * 0.1f), this.fill);
    }

    private void sakura(Canvas canvas, Particle p, int alpha) {
        float r = Math.max(2.0f, p.size * (p.life * 0.45f + 0.55f));
        float w = Math.max(2.0f, 0.62f * r);
        float h = Math.max(3.0f, p.stretch * r);
        int saved = canvas.save();
        canvas.translate(p.x, p.y);
        canvas.rotate(p.rotation);
        tint(this.fill, lighten(p.color, 0.45f), 0.22f * alpha);
        drawPetal(canvas, 1.3f * w, 1.24f * h, 0.0f);
        tint(this.fill, p.color, Math.max(24, alpha));
        drawPetal(canvas, w, h, 0.0f);
        tint(this.fill, lighten(p.color, 0.35f), 0.45f * alpha);
        drawPetal(canvas, w * 0.55f, h * 0.55f, 0.055f * (-h));
        tint(this.stroke, mix(p.color, RIB, 0.55f), Math.min(160.0f, Math.max(28.0f, alpha * 0.55f)));
        this.stroke.setStrokeWidth(Math.max(1.0f, r * 0.08f));
        canvas.drawLine(0.0f, (-h) * 0.28f, 0.0f, h * 0.38f, this.stroke);
        canvas.restoreToCount(saved);
    }

    private void drawPetal(Canvas canvas, float sx, float sy, float ty) {
        int saved = canvas.save();
        canvas.translate(0.0f, ty);
        canvas.scale(sx, sy);
        canvas.drawPath(this.petal, this.fill);
        canvas.restoreToCount(saved);
    }

    private void letter(Canvas canvas, Particle p, int alpha) {
        float size = Math.max(6.0f, p.size);
        float scale = p.style == 4 ? 1.0f : p.life * 0.45f + 0.55f;
        tint(this.letter, p.color, alpha);
        this.letter.setTextSize(size);
        int saved = canvas.save();
        canvas.translate(p.x, p.y);
        canvas.rotate(p.rotation);
        canvas.scale(scale, scale);
        canvas.drawText(p.text, 0.0f, size * 0.35f, this.letter);
        canvas.restoreToCount(saved);
    }

    private static float flicker(Particle p) {
        if (p.flicker <= 0.0f) {
            return 1.0f;
        }
        return (float) Math.sin(p.time * p.flicker + p.flickerPhase) * 0.2f + 0.8f;
    }

    private static void tint(Paint paint, int color, float alpha) {
        paint.setColor(color);
        paint.setAlpha(Math.max(0, Math.min(255, Math.round(alpha))));
    }

    private static int lighten(int color, float amount) {
        return mix(color, -1, amount);
    }

    private static int mix(int a, int b, float t) {
        int r = (a >> 16) & 255;
        int g = (a >> 8) & 255;
        int bl = a & 255;
        r += Math.round((((b >> 16) & 255) - r) * t);
        g += Math.round((((b >> 8) & 255) - g) * t);
        bl += Math.round(((b & 255) - bl) * t);
        return -16777216 | (r << 16) | (g << 8) | bl;
    }

    private static Path petal() {
        Path path = new Path();
        path.moveTo(0.0f, -0.5f);
        path.cubicTo(0.95f, -0.58f, 1.03f, 0.02f, 0.22f, 0.42f);
        path.cubicTo(0.1f, 0.49f, 0.04f, 0.52f, 0.0f, 0.56f);
        path.cubicTo(-0.04f, 0.52f, -0.1f, 0.49f, -0.22f, 0.42f);
        path.cubicTo(-1.03f, 0.02f, -0.95f, -0.58f, 0.0f, -0.5f);
        path.close();
        return path;
    }
}
