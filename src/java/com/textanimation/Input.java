package com.textanimation;

import android.graphics.Canvas;
import android.os.Build;
import android.text.Editable;
import android.text.Layout;
import android.text.TextPaint;
import android.text.TextWatcher;
import android.text.method.PasswordTransformationMethod;
import android.text.style.ReplacementSpan;
import android.view.View;
import android.view.animation.AnimationUtils;
import android.widget.EditText;
import java.lang.ref.WeakReference;
import java.lang.reflect.Field;
import java.util.ArrayList;

final class Input implements TextWatcher {
    private static final float EDGE_DP = 36.0f;
    private static final String PREVIEW = "text_animation_preview";
    private static final long SEND_WINDOW_MS = 1500L;
    private static final float SINK_DP = 2.0f;
    private static final long SWEEP_BASE = 260L;
    private static final int SWEEP_FROM = 5;
    private static final long SWEEP_MAX = 900L;
    private static final long SWEEP_STEP = 14L;

    private final Glyphs glyphs = new Glyphs();
    private final Ghosts ghosts = new Ghosts();
    private final Caret caret = new Caret();
    private final Selection selection = new Selection();
    private final Particles particles = new Particles();
    private final ParticleLayer layer = new ParticleLayer(particles);
    private final ArrayList<Ghost> pending = new ArrayList<>();
    private final int[] location = new int[2];
    private int clip = -1;
    private long shaped = -1L;
    private boolean wanted = true;

    private final TextAnimationCore core;
    private final WeakReference<EditText> ref;
    private boolean owned;
    private String removed;
    private int removedAt;
    private float[] sendTarget;
    private long sendTime;
    private long wake;

    Input(TextAnimationCore core, EditText edit) {
        this.core = core;
        this.ref = new WeakReference<>(edit);
        edit.addTextChangedListener(this);
        refresh(edit);
    }

    void refresh(EditText edit) {
        Config config = this.core.config;
        if (config.caret) {
            own(edit);
        } else {
            release(edit);
        }
        if (!config.selection) {
            this.selection.release(edit);
        }
        if (!config.ghosts) {
            this.ghosts.clear();
        }
        if (!config.particles) {
            this.particles.clear();
            this.layer.detach();
        }
        edit.invalidate();
    }

    void dispose(EditText edit) {
        edit.removeTextChangedListener(this);
        release(edit);
        this.selection.release(edit);
        fail();
        this.pending.clear();
        this.removed = null;
        edit.invalidate();
    }

    void fail() {
        this.glyphs.clear();
        this.ghosts.clear();
        this.particles.clear();
        this.layer.detach();
    }

    boolean owns() {
        return this.owned;
    }

    void want(boolean wanted) {
        this.wanted = wanted;
    }

    void arm(float[] target) {
        this.sendTime = AnimationUtils.currentAnimationTimeMillis();
        this.sendTarget = target;
    }

    void before(EditText edit, Canvas canvas) {
        this.clip = -1;
        this.shaped = -1L;
        Config config = this.core.config;
        long now = AnimationUtils.currentAnimationTimeMillis();
        if (config.selection) {
            this.selection.own(edit);
            this.shaped = this.selection.draw(edit, canvas, config, tint(edit, config), focused(edit), now);
        }
        if (this.glyphs.measure(edit, config, now)) {
            this.clip = canvas.save();
            this.glyphs.clip(canvas);
        }
    }

    void after(EditText edit, Canvas canvas) {
        if (this.clip >= 0) {
            canvas.restoreToCount(this.clip);
            this.clip = -1;
        }
        Config config = this.core.config;
        long now = AnimationUtils.currentAnimationTimeMillis();
        boolean busy;
        long delay = -1L;
        int save = canvas.save();
        try {
            busy = this.ghosts.draw(edit, canvas, config, now)
                    | this.glyphs.draw(edit, canvas, config, now);
            if (this.owned && this.wanted && edit.isCursorVisible()) {
                boolean show = focused(edit) && !this.selection.shown();
                delay = this.caret.draw(edit, canvas, config, tint(edit, config), show, now);
            }
        } finally {
            canvas.restoreToCount(save);
        }
        if (this.shaped == 0L) {
            delay = 0L;
        } else if (this.shaped > 0L) {
            delay = delay > 0L ? Math.min(delay, this.shaped) : this.shaped;
        }
        if (busy || delay == 0L) {
            edit.postInvalidateOnAnimation();
        } else if (delay > 0L) {
            if (this.wake <= now || this.wake > now + delay) {
                this.wake = now + delay;
                edit.postInvalidateDelayed(delay);
            }
        }
    }

    @Override
    public void beforeTextChanged(CharSequence s, int start, int count, int after) {
        this.removed = null;
        this.pending.clear();
        EditText edit = this.ref.get();
        if (edit == null || hidden(edit) || start < 0 || count < 0 || start + count > s.length()) {
            return;
        }
        int end = start + count;
        this.removed = s.subSequence(start, end).toString();
        this.removedAt = start;
        Config config = this.core.config;
        if (count > 0 && (config.ghosts || config.particles) && edit.isShown()) {
            capture(edit, s, start, end);
        }
    }

    @Override
    public void onTextChanged(CharSequence s, int start, int before, int count) {
        String prev = this.removed;
        this.removed = null;
        EditText edit = this.ref.get();
        if (edit == null) {
            return;
        }
        if (prev != null && start == this.removedAt && before == prev.length() && start + count <= s.length()) {
            commit(edit, s, start, prev, count);
        } else {
            this.glyphs.clear();
        }
        this.pending.clear();
    }

    @Override
    public void afterTextChanged(Editable s) {
    }

    private void commit(EditText edit, CharSequence s, int start, String prev, int count) {
        String text = s.toString();
        Clusters clusters = this.core.clusters;
        clusters.reset(text);
        int limit = Math.min(prev.length(), count);
        int prefix = 0;
        while (prefix < limit && prev.charAt(prefix) == text.charAt(start + prefix)) {
            prefix++;
        }
        int suffix = 0;
        while (suffix < limit - prefix
                && prev.charAt(prev.length() - 1 - suffix) == text.charAt(start + count - 1 - suffix)) {
            suffix++;
        }
        int from = clusters.floor(start + prefix);
        int to = clusters.ceil(start + count - suffix);
        int prevEnd = (to - count) + prev.length();
        int removedLen = prevEnd - from;
        int addedLen = to - from;
        if (removedLen == 0 && addedLen == 0) {
            return;
        }
        long now = AnimationUtils.currentAnimationTimeMillis();
        this.glyphs.shift(from, removedLen, addedLen);
        if (removedLen > 0) {
            boolean sent = text.isEmpty() && sent(now);
            vanish(edit, from, prevEnd, sent, addedLen > 0, now);
        }
        if (addedLen > 0) {
            this.glyphs.add(edit, clusters, text, from, to, now);
            this.caret.typed(text, from, to, now);
        } else {
            this.caret.erased(now);
        }
        this.caret.wake(now);
        edit.invalidate();
    }

    private void vanish(EditText edit, int from, int end, boolean sent, boolean replaced, long now) {
        for (int i = this.pending.size() - 1; i >= 0; i--) {
            int offset = this.pending.get(i).offset;
            if (offset < from || offset >= end) {
                this.pending.remove(i);
            }
        }
        if (this.pending.isEmpty()) {
            return;
        }
        Config config = this.core.config;
        boolean particleOnly = config.particles && config.style == 4;
        boolean sweep = config.particles && !sent && !replaced && this.pending.size() >= SWEEP_FROM;
        if (sweep) {
            stagger(this.pending);
        }
        if ((config.ghosts || sweep) && !sent && !particleOnly) {
            for (int i = 0; i < this.pending.size(); i++) {
                Ghost ghost = this.pending.get(i);
                if (!ghost.custom) {
                    this.ghosts.add(ghost, replaced || sweep, now);
                }
            }
        }
        if (!config.particles) {
            return;
        }
        float[] target = (sent && config.burst)
                ? (this.sendTarget != null ? this.sendTarget : edge(edit))
                : null;
        if (this.particles.burst(edit, config, this.pending, target)) {
            this.layer.attach(edit);
            if (config.haptic) {
                haptic(edit, target != null);
            }
        }
    }

    private static void stagger(ArrayList<Ghost> list) {
        float left = Float.MAX_VALUE;
        float right = -Float.MAX_VALUE;
        for (int i = 0; i < list.size(); i++) {
            Ghost g = list.get(i);
            left = Math.min(left, g.x);
            right = Math.max(right, g.x + g.width);
        }
        float span = Math.max(1.0f, right - left);
        long total = Math.min(SWEEP_MAX, list.size() * SWEEP_STEP + SWEEP_BASE);
        for (int i = 0; i < list.size(); i++) {
            Ghost g = list.get(i);
            g.delay = Math.round(((g.x - left) * (float) total) / span);
            g.wipe = Math.max(1L, Math.round(((float) total * Math.max(1.0f, g.width)) / span));
        }
    }

    private void capture(EditText edit, CharSequence s, int start, int end) {
        Layout layout = edit.getLayout();
        if (layout == null) {
            return;
        }
        String text = s.toString();
        Clusters clusters = this.core.clusters;
        clusters.reset(text);
        TextPaint paint = edit.getPaint();
        float padLeft = edit.getCompoundPaddingLeft();
        int padTop = edit.getTotalPaddingTop();
        int scrollY = edit.getScrollY();
        int topLine = layout.getLineForVertical(scrollY - padTop);
        int bottomLine = layout.getLineForVertical((scrollY + edit.getHeight()) - padTop);
        int from = Math.max(clusters.floor(start), layout.getLineStart(topLine));
        int to = Math.min(end, layout.getLineEnd(bottomLine));
        int i = from;
        while (i < to && this.pending.size() < 160) {
            int next = clusters.next(i, to);
            if (!Clusters.blank(text, i, next)) {
                ReplacementSpan span = Clusters.image(s, i, next);
                float width = span != null
                        ? span.getSize(paint, s, i, next, null)
                        : paint.measureText(text, i, next);
                float x = layout.getPrimaryHorizontal(i) + padLeft;
                if (layout.isRtlCharAt(i)) {
                    x -= width;
                }
                int line = layout.getLineForOffset(i);
                this.pending.add(new Ghost(
                        i,
                        text.substring(i, next),
                        x,
                        layout.getLineBaseline(line) + padTop,
                        width,
                        layout.getLineTop(line) + padTop,
                        layout.getLineTop(line + 1) + padTop,
                        Clusters.emoji(s, i, next),
                        Clusters.custom(s, i, next),
                        span
                ));
            }
            i = next;
        }
    }

    private boolean sent(long now) {
        boolean ok = this.sendTime != 0L && now - this.sendTime < SEND_WINDOW_MS;
        this.sendTime = 0L;
        return ok;
    }

    private float[] edge(EditText edit) {
        edit.getLocationInWindow(this.location);
        float density = edit.getResources().getDisplayMetrics().density;
        boolean rtl = edit.getLayoutDirection() == 1;
        float x = rtl
                ? this.location[0] - EDGE_DP * density
                : (this.location[0] + edit.getWidth()) + EDGE_DP * density;
        float y = (this.location[1] + edit.getHeight()) - SINK_DP * density;
        return new float[]{x, y};
    }

    private void own(EditText edit) {
        Field field = this.core.telegram.allowCursorField;
        if (this.owned || field == null) {
            return;
        }
        try {
            this.wanted = field.getBoolean(edit);
            field.setBoolean(edit, false);
            this.owned = true;
        } catch (IllegalAccessException e) {
            Logs.error("own caret", e);
        }
    }

    private void release(EditText edit) {
        Field field = this.core.telegram.allowCursorField;
        if (!this.owned || field == null) {
            return;
        }
        this.owned = false;
        this.caret.reset();
        try {
            field.setBoolean(edit, this.wanted);
        } catch (IllegalAccessException e) {
            Logs.error("release caret", e);
        }
    }

    private int tint(EditText edit, Config config) {
        return config.tint == 1
                ? this.core.telegram.accent(edit)
                : this.core.telegram.caretColor(edit);
    }

    private static boolean focused(EditText edit) {
        return edit.isFocused() || PREVIEW.equals(edit.getTag());
    }

    private static boolean hidden(EditText edit) {
        return edit.getTransformationMethod() instanceof PasswordTransformationMethod;
    }

    private static void haptic(View view, boolean send) {
        int type;
        if (!send) {
            type = 3;
        } else if (Build.VERSION.SDK_INT >= 30) {
            type = 16;
        } else {
            type = 0;
        }
        view.performHapticFeedback(type);
    }
}
