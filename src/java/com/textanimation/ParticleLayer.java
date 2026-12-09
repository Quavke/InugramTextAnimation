package com.textanimation;

import android.graphics.Canvas;
import android.graphics.ColorFilter;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.drawable.Drawable;
import android.view.View;
import android.view.ViewGroup;
import android.view.animation.AnimationUtils;
import java.lang.ref.WeakReference;

final class ParticleLayer extends Drawable {
    private WeakReference<ViewGroup> host;
    private long last;
    private final int[] location = new int[2];
    private final Particles particles;
    private final Runnable sweep = this::sweep;

    ParticleLayer(Particles particles) {
        this.particles = particles;
    }

    void attach(View view) {
        View root = view.getRootView();
        if (root == host()) {
            invalidateSelf();
            return;
        }
        detach();
        if (root instanceof ViewGroup && view.getWindowToken() != null) {
            ViewGroup vg = (ViewGroup) root;
            host = new WeakReference<>(vg);
            last = 0L;
            setBounds(0, 0, vg.getWidth(), vg.getHeight());
            vg.getOverlay().add(this);
        } else {
            particles.clear();
        }
    }

    void detach() {
        ViewGroup vg = host();
        host = null;
        if (vg != null) {
            vg.removeCallbacks(sweep);
            vg.getOverlay().remove(this);
        }
    }

    @Override
    public void draw(Canvas canvas) {
        ViewGroup vg = host();
        if (vg == null) {
            return;
        }
        int save = canvas.save();
        try {
            long now = AnimationUtils.currentAnimationTimeMillis();
            if (last != 0L) {
                particles.step(now - last);
            }
            last = now;
            Rect bounds = getBounds();
            if (bounds.right != vg.getWidth() || bounds.bottom != vg.getHeight()) {
                setBounds(0, 0, vg.getWidth(), vg.getHeight());
            }
            vg.getLocationInWindow(location);
            canvas.translate(-location[0], -location[1]);
            particles.draw(canvas);
        } catch (Throwable t) {
            Logs.error("particles", t);
            particles.clear();
        } finally {
            canvas.restoreToCount(save);
        }
        if (particles.isEmpty()) {
            vg.post(sweep);
        } else {
            invalidateSelf();
        }
    }

    private ViewGroup host() {
        return host == null ? null : host.get();
    }

    private void sweep() {
        if (particles.isEmpty()) {
            detach();
        }
    }

    @Override
    public int getOpacity() {
        return PixelFormat.TRANSLUCENT;
    }

    @Override
    public void setAlpha(int alpha) {}

    @Override
    public void setColorFilter(ColorFilter colorFilter) {}
}
