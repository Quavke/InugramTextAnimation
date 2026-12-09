package com.textanimation;

import android.text.Spanned;
import android.text.style.DynamicDrawableSpan;
import android.text.style.ReplacementSpan;
import java.text.BreakIterator;

final class Clusters {
    private final BreakIterator iterator = BreakIterator.getCharacterInstance();
    private String text = "";

    void reset(String value) {
        text = value;
        iterator.setText(value);
    }

    int floor(int index) {
        if (index <= 0) {
            return 0;
        }
        if (index >= text.length()) {
            return text.length();
        }
        if (iterator.isBoundary(index)) {
            return index;
        }
        int prev = iterator.preceding(index);
        return prev == BreakIterator.DONE ? index : prev;
    }

    int ceil(int index) {
        if (index <= 0) {
            return 0;
        }
        if (index >= text.length()) {
            return text.length();
        }
        if (iterator.isBoundary(index)) {
            return index;
        }
        int next = iterator.following(index);
        return next == BreakIterator.DONE ? index : next;
    }

    int next(int index, int end) {
        int next = iterator.following(index);
        return (next == BreakIterator.DONE || next > end) ? end : next;
    }

    static boolean blank(CharSequence cs, int start, int end) {
        for (int i = start; i < end; i++) {
            char ch = cs.charAt(i);
            if (!Character.isWhitespace(ch) && !Character.isSpaceChar(ch)) {
                return false;
            }
        }
        return true;
    }

    static boolean emoji(CharSequence cs, int start, int end) {
        if (cs instanceof Spanned) {
            ReplacementSpan[] spans = ((Spanned) cs).getSpans(start, end, ReplacementSpan.class);
            if (spans.length > 0) {
                return true;
            }
        }
        int i = start;
        while (i < end) {
            int cp = Character.codePointAt(cs, i);
            if ((cp >= 0x1F000 && cp <= 0x1FAFF)
                    || (cp >= 0x2600 && cp <= 0x27BF)
                    || (cp >= 0x2B00 && cp <= 0x2BFF)
                    || (cp >= 0xE0020 && cp <= 0xE007F)
                    || cp == 0x200D
                    || cp == 0xFE0F
                    || cp == 0x20E3) {
                return true;
            }
            i += Character.charCount(cp);
        }
        return false;
    }

    static ReplacementSpan image(CharSequence cs, int start, int end) {
        if (!(cs instanceof Spanned)) {
            return null;
        }
        ReplacementSpan[] spans = ((Spanned) cs).getSpans(start, end, ReplacementSpan.class);
        for (ReplacementSpan span : spans) {
            if (span instanceof DynamicDrawableSpan) {
                return span;
            }
        }
        return null;
    }

    static boolean custom(CharSequence cs, int start, int end) {
        if (!(cs instanceof Spanned)) {
            return false;
        }
        ReplacementSpan[] spans = ((Spanned) cs).getSpans(start, end, ReplacementSpan.class);
        for (ReplacementSpan span : spans) {
            if (!(span instanceof DynamicDrawableSpan)) {
                return true;
            }
        }
        return false;
    }
}
