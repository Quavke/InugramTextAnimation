package com.textanimation;

import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.Region;
import android.os.Build;
import android.text.Editable;
import android.text.Layout;
import android.text.Spanned;
import android.text.TextPaint;
import android.text.style.MetricAffectingSpan;
import android.text.style.ReplacementSpan;
import android.text.style.UnderlineSpan;
import android.widget.EditText;
import java.text.BreakIterator;
import java.util.ArrayList;

final class Glyphs {
    private static final int LIMIT = 160;
    private final ArrayList<Glyph> items = new ArrayList<>();
    private final Paint blurPaint = new Paint();

    static final class Glyph {
        int start;
        int end;
        final String text;
        final boolean emoji;
        final long time;
        float left;
        float top;
        float right;
        float bottom;
        float baseline;
        float advLeft;
        float advRight;

        Glyph(int start, int end, String text, boolean emoji, long time) {
            this.start = start;
            this.end = end;
            this.text = text;
            this.emoji = emoji;
            this.time = time;
        }
    }

    void clear() {
        items.clear();
    }

    void add(EditText view, Clusters clusters, String str, int start, int end, long now) {
        Editable text = view.getText();
        int i = start;
        while (i < end && items.size() < LIMIT) {
            int next = clusters.next(i, end);
            if (!Clusters.blank(str, i, next) && !Clusters.custom(text, i, next)) {
                items.add(new Glyph(i, next, str.substring(i, next), Clusters.emoji(text, i, next), now));
            }
            i = next;
        }
    }

    void shift(int start, int oldLen, int newLen) {
        int oldEnd = start + oldLen;
        int delta = newLen - oldLen;
        for (int i = items.size() - 1; i >= 0; i--) {
            Glyph g = items.get(i);
            if (g.end <= start) {
                continue;
            }
            if (g.start >= oldEnd) {
                g.start += delta;
                g.end += delta;
            } else {
                items.remove(i);
            }
        }
    }

    boolean measure(EditText view, Config config, long now) {
        if (items.isEmpty()) {
            return false;
        }
        Layout layout = view.getLayout();
        if (layout == null) {
            items.clear();
            return false;
        }
        CharSequence text = view.getText();
        TextPaint paint = view.getPaint();
        if (text == null || paint == null || text.length() <= 0) {
            return false;
        }
        int len = text.length();
        float padLeft = view.getCompoundPaddingLeft();
        float padTop = view.getTotalPaddingTop();
        float pad = Math.max(view.getResources().getDisplayMetrics().density * 1.5f, 3.0f);
        int lineCount = layout.getLineCount();
        String str = text.toString();
        boolean isSpanned = text instanceof Spanned;
        BreakIterator it = BreakIterator.getCharacterInstance();
        it.setText(str);

        TextPaint workPaint = new TextPaint();
        Paint.FontMetrics fm = new Paint.FontMetrics();
        Rect bounds = new Rect();
        Path path = new Path();
        RectF pathBounds = new RectF();
        RectF box = new RectF();
        float[] adv = new float[2];

        for (int i = items.size() - 1; i >= 0; i--) {
            Glyph g = items.get(i);
            if (now - g.time >= config.duration || g.end > len || g.start < 0 || g.start >= g.end) {
                items.remove(i);
                continue;
            }

            int line = layout.getLineForOffset(g.start);
            float lineTop = layout.getLineTop(line) + padTop;
            float lineBottom = layout.getLineBottom(line) + padTop;
            float baseline = layout.getLineBaseline(line) + padTop;
            g.baseline = baseline;

            measureCluster(
                    text, str, layout, paint, workPaint, fm, bounds, path, pathBounds,
                    isSpanned, g.start, g.end, line, padLeft, padTop, box, adv);

            float advLeft = adv[0];
            float advRight = adv[1];
            g.advLeft = advLeft;
            g.advRight = advRight;

            float rawL;
            float rawT;
            float rawR;
            float rawB;
            if (g.emoji) {
                rawL = advLeft;
                rawR = advRight;
                rawT = Math.min(lineTop, baseline + fm.top);
                rawB = Math.max(lineBottom, baseline + fm.bottom);
            } else {
                rawL = box.left;
                rawT = box.top;
                rawR = box.right;
                rawB = box.bottom;
            }

            float l = rawL - pad;
            float t = rawT - pad;
            float r = rawR + pad;
            float b = rawB + pad;

            if (line == 0) {
                t = Math.min(t, Math.min(lineTop, baseline + fm.top) - pad);
            }
            if (line == lineCount - 1) {
                b = Math.max(b, Math.max(lineBottom, baseline + fm.bottom) + pad);
            }

            int lineStart = layout.getLineStart(line);
            int lineEnd = layout.getLineVisibleEnd(line);

            if (g.start > lineStart) {
                int prev = it.preceding(g.start);
                if (prev >= lineStart && !Clusters.blank(str, prev, g.start)) {
                    measureCluster(
                            text, str, layout, paint, workPaint, fm, bounds, path, pathBounds,
                            isSpanned, prev, g.start, line, padLeft, padTop, box, adv);
                    if (adv[1] <= advLeft + 0.5f) {
                        l = Math.max(l, box.right < rawL ? (box.right + rawL) * 0.5f : rawL - 0.5f);
                    } else if (adv[0] >= advRight - 0.5f) {
                        r = Math.min(r, rawR < box.left ? (rawR + box.left) * 0.5f : rawR + 0.5f);
                    }
                }
            }

            if (g.end < lineEnd) {
                int next = it.following(g.end);
                if (next >= 0 && next <= lineEnd && !Clusters.blank(str, g.end, next)) {
                    measureCluster(
                            text, str, layout, paint, workPaint, fm, bounds, path, pathBounds,
                            isSpanned, g.end, next, line, padLeft, padTop, box, adv);
                    if (adv[1] <= advLeft + 0.5f) {
                        l = Math.max(l, box.right < rawL ? (box.right + rawL) * 0.5f : rawL - 0.5f);
                    } else if (adv[0] >= advRight - 0.5f) {
                        r = Math.min(r, rawR < box.left ? (rawR + box.left) * 0.5f : rawR + 0.5f);
                    }
                }
            }

            if (line > 0 && t < lineTop) {
                float adj = adjEdge(
                        text, str, layout, paint, workPaint, fm, bounds, path, pathBounds,
                        it, isSpanned, line - 1, padLeft, padTop, l, r, true, box, adv);
                if (adj > -999999.0f) {
                    t = Math.max(t, adj < rawT ? (adj + rawT) * 0.5f : rawT - 0.5f);
                }
            }

            if (line + 1 < lineCount && b > lineBottom) {
                float adj = adjEdge(
                        text, str, layout, paint, workPaint, fm, bounds, path, pathBounds,
                        it, isSpanned, line + 1, padLeft, padTop, l, r, false, box, adv);
                if (adj < 999999.0f) {
                    b = Math.min(b, rawB < adj ? (rawB + adj) * 0.5f : rawB + 0.5f);
                }
            }

            g.left = l;
            g.top = t;
            g.right = r;
            g.bottom = b;
        }

        return !items.isEmpty();
    }

    private static boolean measureCluster(
            CharSequence text,
            String str,
            Layout layout,
            TextPaint basePaint,
            TextPaint workPaint,
            Paint.FontMetrics fm,
            Rect bounds,
            Path path,
            RectF pathBounds,
            boolean isSpanned,
            int start,
            int end,
            int line,
            float padLeft,
            float padTop,
            RectF outRect,
            float[] outAdv) {
        workPaint.set(basePaint);
        if (isSpanned) {
            MetricAffectingSpan[] spans = ((Spanned) text).getSpans(start, end, MetricAffectingSpan.class);
            if (spans != null) {
                for (MetricAffectingSpan span : spans) {
                    if (!(span instanceof ReplacementSpan) && span != null) {
                        span.updateMeasureState(workPaint);
                    }
                }
            }
        }

        float h0 = layout.getPrimaryHorizontal(start);
        float h1 = layout.getLineForOffset(end) == line ? layout.getPrimaryHorizontal(end) : h0;
        if (h1 == h0) {
            float w = workPaint.measureText(str, start, end);
            h1 = layout.isRtlCharAt(start) ? h0 - w : h0 + w;
        }
        float advLeft = Math.min(h0, h1) + padLeft;
        float advRight = Math.max(h0, h1) + padLeft;
        outAdv[0] = advLeft;
        outAdv[1] = advRight;

        float lineTop = layout.getLineTop(line) + padTop;
        float lineBottom = layout.getLineBottom(line) + padTop;
        float baseline = layout.getLineBaseline(line) + padTop;
        workPaint.getFontMetrics(fm);

        if (Clusters.image(text, start, end) != null) {
            outRect.left = advLeft;
            outRect.right = advRight;
            outRect.top = Math.min(lineTop, baseline + fm.top);
            outRect.bottom = Math.max(lineBottom, baseline + fm.bottom);
            return true;
        }

        workPaint.getTextBounds(str, start, end, bounds);
        path.reset();
        workPaint.getTextPath(str, start, end, 0.0f, 0.0f, path);
        boolean boundsEmpty = bounds.isEmpty();
        boolean pathEmpty = path.isEmpty();
        if (boundsEmpty && pathEmpty) {
            outRect.left = advLeft;
            outRect.top = lineTop;
            outRect.right = advRight;
            outRect.bottom = lineBottom;
            return false;
        }

        float l;
        float t;
        float r;
        float b;
        if (!boundsEmpty) {
            l = bounds.left;
            t = bounds.top;
            r = bounds.right;
            b = bounds.bottom;
            if (!pathEmpty) {
                path.computeBounds(pathBounds, true);
                l = Math.min(l, pathBounds.left);
                t = Math.min(t, pathBounds.top);
                r = Math.max(r, pathBounds.right);
                b = Math.max(b, pathBounds.bottom);
            }
        } else {
            path.computeBounds(pathBounds, true);
            l = pathBounds.left;
            t = pathBounds.top;
            r = pathBounds.right;
            b = pathBounds.bottom;
        }

        float effBaseline = baseline + workPaint.baselineShift;
        l = advLeft + l;
        t = effBaseline + t;
        r = advLeft + r;
        b = effBaseline + b;

        boolean underlined = workPaint.isUnderlineText();
        if (!underlined && isSpanned) {
            UnderlineSpan[] u = ((Spanned) text).getSpans(start, end, UnderlineSpan.class);
            underlined = u != null && u.length > 0;
        }
        if (underlined) {
            b = Math.max(b, effBaseline + fm.bottom);
        }

        outRect.left = l;
        outRect.top = t;
        outRect.right = r;
        outRect.bottom = b;
        return true;
    }

    private static float adjEdge(
            CharSequence text,
            String str,
            Layout layout,
            TextPaint basePaint,
            TextPaint workPaint,
            Paint.FontMetrics fm,
            Rect bounds,
            Path path,
            RectF pathBounds,
            BreakIterator it,
            boolean isSpanned,
            int line,
            float padLeft,
            float padTop,
            float clipLeft,
            float clipRight,
            boolean findMaxBottom,
            RectF box,
            float[] adv) {
        float best = findMaxBottom ? -1000000.0f : 1000000.0f;
        int lineStart = layout.getLineStart(line);
        int lineEnd = layout.getLineVisibleEnd(line);
        if (lineStart >= lineEnd) {
            return best;
        }
        if (layout.getLineLeft(line) + padLeft >= clipRight
                || layout.getLineRight(line) + padLeft <= clipLeft) {
            return best;
        }

        int start = lineStart;
        int end = lineEnd;
        if (lineEnd - lineStart > 64) {
            int o1 = layout.getOffsetForHorizontal(line, clipLeft - padLeft);
            int o2 = layout.getOffsetForHorizontal(line, clipRight - padLeft);
            int lo = Math.min(o1, o2);
            int hi = Math.max(o1, o2);
            int p = it.preceding(lo);
            if (p >= lineStart) {
                start = p;
            }
            int f = it.following(hi);
            if (f >= 0 && f <= lineEnd) {
                end = f;
            }
        }

        for (int i = start; i < end; ) {
            int next = it.following(i);
            if (next < 0 || next > lineEnd) {
                next = lineEnd;
            }
            if (next <= i) {
                break;
            }
            if (!Clusters.blank(str, i, next)) {
                measureCluster(
                        text, str, layout, basePaint, workPaint, fm, bounds, path, pathBounds,
                        isSpanned, i, next, line, padLeft, padTop, box, adv);
                if (box.right > clipLeft && box.left < clipRight) {
                    best = findMaxBottom ? Math.max(best, box.bottom) : Math.min(best, box.top);
                }
            }
            i = next;
        }
        return best;
    }

    @SuppressWarnings("deprecation")
    void clip(Canvas canvas) {
        for (int i = 0; i < items.size(); i++) {
            Glyph g = items.get(i);
            if (Build.VERSION.SDK_INT >= 26) {
                canvas.clipOutRect(g.left, g.top, g.right, g.bottom);
            } else {
                canvas.clipRect(g.left, g.top, g.right, g.bottom, Region.Op.DIFFERENCE);
            }
        }
    }

    boolean draw(EditText view, Canvas canvas, Config config, long now) {
        if (items.isEmpty()) {
            return false;
        }
        Layout layout = view.getLayout();
        if (layout == null) {
            return false;
        }
        TextPaint paint = view.getPaint();
        int origColor = paint.getColor();
        int origAlpha = paint.getAlpha();
        float density = view.getResources().getDisplayMetrics().density;
        float slidePx = config.slide ? Motion.SLIDE_DP * density : 0.0f;
        float blurPx = config.blur ? Motion.BLUR_DP * density : 0.0f;
        float pivotOffsetY = paint.getTextSize() / 3.0f;
        float padLeft = view.getCompoundPaddingLeft();
        float padTop = view.getTotalPaddingTop();

        if (blurPx > 0.0f) {
            blurPaint.set(paint);
        }

        int count = items.size();
        float dur = Math.max(config.duration, 1);
        int easing = config.easing;

        try {
            for (int i = 0; i < count; i++) {
                Glyph g = items.get(i);
                float t = Motion.clamp((now - g.time) / dur);
                int save = canvas.save();
                try {
                    if (g.emoji) {
                        float cx = (g.advLeft + g.advRight) * 0.5f;
                        float cy = (g.top + g.bottom) * 0.5f;
                        float popScale = Easing.pop(easing, t);
                        Motion.pop(canvas, config, cx, cy, popScale, t);
                        int alpha = (int) (Motion.clamp(t * 3.0f) * origAlpha);
                        paint.setAlpha(alpha);
                        canvas.clipRect(g.left, g.top, g.right, g.bottom);
                        canvas.translate(padLeft, padTop);
                        layout.draw(canvas);
                    } else {
                        float eased = Easing.apply(easing, t);
                        float clamped = Motion.clamp(eased);
                        canvas.translate(0.0f, -slidePx * (1.0f - eased));
                        Motion.transform(
                                canvas,
                                config,
                                (g.advLeft + g.advRight) * 0.5f,
                                g.baseline - pivotOffsetY,
                                eased);
                        if (blurPx > 0.0f && clamped < 1.0f) {
                            float inv = 1.0f - clamped;
                            int blurAlpha = (int) (inv * origAlpha);
                            if (blurAlpha > 4) {
                                blurPaint.setAlpha(blurAlpha);
                                blurPaint.setMaskFilter(Motion.blur(inv * blurPx));
                                canvas.drawText(g.text, g.advLeft, g.baseline, blurPaint);
                            }
                        }
                        int sharpAlpha = (int) (Motion.sharp(clamped) * origAlpha);
                        if (sharpAlpha > 0) {
                            canvas.clipRect(g.left, g.top, g.right, g.bottom);
                            canvas.translate(padLeft, padTop);
                            paint.setAlpha(sharpAlpha);
                            layout.draw(canvas);
                        }
                    }
                } finally {
                    canvas.restoreToCount(save);
                }
            }
            return true;
        } finally {
            paint.setColor(origColor);
            blurPaint.setMaskFilter(null);
        }
    }
}
