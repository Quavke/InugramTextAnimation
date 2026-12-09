package com.textanimation;

import android.text.style.ReplacementSpan;

final class Ghost {
    final int offset;
    final String text;
    final float x;
    final float baseline;
    final float width;
    final float top;
    final float bottom;
    final boolean emoji;
    final boolean custom;
    final ReplacementSpan span;

    long time;
    long delay;
    long wipe;
    boolean still;

    Ghost(
            int offset,
            String text,
            float x,
            float baseline,
            float width,
            float top,
            float bottom,
            boolean emoji,
            boolean custom,
            ReplacementSpan span) {
        this.offset = offset;
        this.text = text;
        this.x = x;
        this.baseline = baseline;
        this.width = width;
        this.top = top;
        this.bottom = bottom;
        this.emoji = emoji;
        this.custom = custom;
        this.span = span;
    }
}
