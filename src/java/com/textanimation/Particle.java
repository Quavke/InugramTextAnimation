package com.textanimation;

import java.util.Random;

final class Particle {
    private static final float TWO_PI = 6.2831855f;
    private static final float SPREAD_X = 1.3f;
    private static final float SPREAD_Y = 1.25f;
    private static final int[] SAKURA = {
        0xFFFFD7E4,
        0xFFFFC2D6,
        0xFFFFAECB,
        0xFFFB98BC
    };

    int style;
    float x;
    float y;
    float vx;
    float vy;
    float size;
    int color;
    String text;
    float life;
    float time;
    float rotation;
    float stretch;
    float flicker;
    float flickerPhase;

    private float decay;
    private float gravity;
    private float drag;
    private float wind;
    private float spin;
    private float spinDamping;
    private float wobble;
    private float wobblePhase;
    private float wobbleSpeed;
    private float turbulence;
    private float turbulenceFx;
    private float turbulenceFy;
    private float turbulencePx;
    private float turbulencePy;
    private float targetX;
    private float targetY;
    private float pull;
    private float absorb;
    private float wait;
    private float minX;
    private float maxX;
    private float maxY;
    private float restitution;
    private boolean bounded;

    Particle() {
    }

    void init(Random rng, int style, float x, float y, int color, float baseSize, String text) {
        this.style = style;
        this.x = x;
        this.y = y;
        this.color = color;
        this.text = text;
        this.life = 1.0f;
        this.time = 0.0f;
        this.rotation = rng.nextFloat() * 360.0f;
        this.stretch = 1.0f;
        this.flicker = 0.0f;
        this.flickerPhase = rng.nextFloat() * TWO_PI;
        this.wind = 0.0f;
        this.spinDamping = 1.0f;
        this.wobble = 0.0f;
        this.wobblePhase = rng.nextFloat() * TWO_PI;
        this.wobbleSpeed = 0.08f;
        this.turbulence = 0.0f;
        this.turbulencePx = rng.nextFloat() * TWO_PI;
        this.turbulencePy = rng.nextFloat() * TWO_PI;
        this.pull = 0.0f;
        this.wait = 0.0f;
        this.bounded = false;

        float s = Math.max(1.0f, baseSize);
        switch (style) {
            case 1:
                snow(rng, s);
                break;
            case 2:
                sakura(rng, s);
                break;
            case 3:
                letters(rng, s);
                break;
            case 4:
                fall(rng, s);
                break;
            default:
                dust(rng, s);
                break;
        }
    }

    void push(float dx, float dy) {
        this.vx += dx * 1.5f;
        this.vy += dy * 0.5f;
    }

    void drift(Random rng) {
        this.vx = Math.abs(this.vx) * 0.35f + range(rng, 0.5f, 1.8f);
        this.vy = Math.min(this.vy, 0.0f) * 0.4f - range(rng, 0.3f, 1.1f);
        this.wind = Math.abs(this.wind) + range(rng, 0.004f, 0.012f);
        if (this.style == 0) {
            this.gravity = -range(rng, 0.002f, 0.008f);
            this.decay *= 0.7f;
            this.size *= range(rng, 0.6f, 1.0f);
        }
    }

    void bound(float minX, float maxX, float maxY) {
        this.minX = minX;
        this.maxX = maxX;
        this.maxY = maxY;
    }

    void attract(float targetX, float targetY, float pull, float absorb) {
        this.targetX = targetX;
        this.targetY = targetY;
        this.pull = pull;
        this.absorb = absorb;
        this.bounded = false;
        this.gravity *= 0.3f;
        this.decay *= 0.8f;

        float dx = targetX - this.x;
        float dy = targetY - this.y;
        float effectivePull = Math.max(1.0f, pull / Math.max(0.01f, this.drag));
        float dist = (float) Math.sqrt(dx * dx + dy * dy);
        float frames = Math.min(150.0f, dist / effectivePull + 12.0f);
        this.decay = Math.min(this.decay, 0.5f / frames);
    }

    void hold(float wait) {
        this.wait = wait;
    }

    float alpha() {
        if (this.wait > 0.0f) {
            return this.style == 4 ? 1.0f : 0.0f;
        }
        float t = Motion.clamp(this.life);
        if (this.style == 4) {
            return Math.min(1.0f, t / 0.2f);
        }
        return t * t * (3.0f - 2.0f * t);
    }

    boolean step(float dt) {
        if (this.wait > 0.0f) {
            this.wait -= dt;
            return true;
        }
        this.time += dt;
        this.wobblePhase += this.wobbleSpeed * dt;
        this.vx += this.wind * dt;
        if (this.turbulence != 0.0f) {
            this.vx += (float) Math.sin(this.time * this.turbulenceFx + this.turbulencePx)
                    * this.turbulence * dt;
            this.vy += (float) Math.cos(this.time * this.turbulenceFy + this.turbulencePy)
                    * this.turbulence * 0.6f * dt;
        }
        if (this.pull > 0.0f) {
            float dx = this.targetX - this.x;
            float dy = this.targetY - this.y;
            float dist = (float) Math.sqrt(dx * dx + dy * dy);
            if (dist > 1.0f) {
                this.vx += (dx / dist) * this.pull * dt;
                this.vy += (dy / dist) * this.pull * dt;
            }
            if (dist < this.absorb) {
                this.life -= 0.12f * dt;
            }
        }
        float wobbleOffset = this.wobble == 0.0f
                ? 0.0f
                : (float) Math.sin(this.wobblePhase) * this.wobble;
        this.x += (this.vx + wobbleOffset) * dt;
        this.y += this.vy * dt;
        if (this.style == 2 && this.wobble != 0.0f) {
            this.y += (float) Math.cos(this.wobblePhase * 2.0f) * this.wobble * 0.18f * dt;
            this.rotation += (float) Math.cos(this.wobblePhase) * 1.9f * dt;
        }
        this.vy += this.gravity * dt;
        float damp = (float) Math.pow(1.0f - Math.min(0.5f, this.drag), dt);
        this.vx *= damp;
        this.vy *= 1.0f - (1.0f - damp) * 0.55f;
        this.rotation += this.spin * dt;
        if (this.spinDamping < 1.0f) {
            this.spin *= (float) Math.pow(this.spinDamping, dt);
        }
        if (this.bounded && this.maxX > this.minX) {
            collide(dt);
        }
        this.life -= this.decay * dt;
        return this.life > 0.0f;
    }

    private void collide(float dt) {
        float r = this.size * 0.32f;
        if (this.x - r < this.minX) {
            this.x = this.minX + r;
            if (this.vx < 0.0f) {
                this.vx = -this.vx * this.restitution;
            }
        } else if (this.x + r > this.maxX) {
            this.x = this.maxX - r;
            if (this.vx > 0.0f) {
                this.vx = -this.vx * this.restitution;
            }
        }
        if (this.y + r <= this.maxY) {
            return;
        }
        this.y = this.maxY - r;
        if (this.vy > 0.0f) {
            this.vy = this.vy < this.gravity * 2.5f ? 0.0f : -this.vy * this.restitution;
        }
        this.vx *= (float) Math.pow(0.965f, dt);
        float targetSpin = (float) Math.toDegrees(this.vx / Math.max(1.0f, r));
        this.spin += (targetSpin - this.spin) * Math.min(1.0f, dt * 0.25f);
    }

    private void dust(Random rng, float baseSize) {
        float angle = rng.nextFloat() * TWO_PI;
        float speed = range(rng, 0.6f, 2.6f);
        this.vx = (float) Math.cos(angle) * speed * SPREAD_X;
        this.vy = (float) Math.sin(angle) * speed * SPREAD_Y * 0.6f - range(rng, 0.5f, 1.3f);
        this.size = Math.max(1.5f, range(rng, baseSize / 11.0f, baseSize / 5.5f));
        this.decay = range(rng, 0.014f, 0.032f);
        this.gravity = 0.012f;
        this.drag = 0.05f;
        this.wind = range(rng, -0.01f, 0.01f);
        this.turbulence = 0.055f;
        this.turbulenceFx = range(rng, 0.11f, 0.23f);
        this.turbulenceFy = range(rng, 0.09f, 0.19f);
        this.flicker = range(rng, 0.25f, 0.5f);
        this.spin = range(rng, -4.0f, 4.0f);
    }

    private void snow(Random rng, float baseSize) {
        this.vx = range(rng, -0.8f, 0.8f) * SPREAD_X;
        this.vy = range(rng, -0.6f, 0.25f) * SPREAD_Y;
        this.size = Math.max(2.0f, range(rng, baseSize / 9.0f, baseSize / 5.5f));
        this.decay = range(rng, 0.007f, 0.015f);
        this.gravity = 0.014f;
        this.drag = 0.025f;
        this.wind = range(rng, 0.004f, 0.014f);
        this.wobble = range(rng, 0.45f, 1.3f);
        this.wobbleSpeed = range(rng, 0.05f, 0.09f);
        this.spin = range(rng, -2.5f, 2.5f);
        this.spinDamping = 0.998f;
        this.turbulence = 0.012f;
        this.turbulenceFx = range(rng, 0.06f, 0.14f);
        this.turbulenceFy = range(rng, 0.05f, 0.12f);
    }

    private void sakura(Random rng, float baseSize) {
        this.color = SAKURA[rng.nextInt(SAKURA.length)];
        this.vx = range(rng, -0.9f, 1.2f) * SPREAD_X * 0.8f + range(rng, 0.05f, 0.3f);
        this.vy = range(rng, -1.0f, 0.15f) * SPREAD_Y * 0.55f;
        this.size = Math.max(2.6f, range(rng, baseSize / 6.8f, baseSize / 4.4f));
        this.decay = range(rng, 0.006f, 0.013f);
        this.gravity = 0.03f;
        this.drag = 0.03f;
        this.wind = range(rng, 0.004f, 0.014f);
        this.wobble = range(rng, 0.8f, 1.8f);
        this.wobbleSpeed = range(rng, 0.045f, 0.075f);
        this.spin = range(rng, -2.2f, 2.2f);
        this.spinDamping = 0.985f;
        this.stretch = range(rng, 1.45f, 2.0f);
        this.turbulence = 0.008f;
        this.turbulenceFx = range(rng, 0.05f, 0.12f);
        this.turbulenceFy = range(rng, 0.04f, 0.1f);
    }

    private void letters(Random rng, float baseSize) {
        float angle = range(rng, -1.1f, 1.1f) - 1.5707964f;
        float speed = range(rng, 1.6f, 3.8f);
        this.vx = (float) Math.cos(angle) * speed * SPREAD_X;
        this.vy = (float) Math.sin(angle) * speed * SPREAD_Y;
        this.size = Math.max(4.0f, baseSize * range(rng, 0.5f, 0.72f));
        this.decay = range(rng, 0.014f, 0.028f);
        this.gravity = 0.09f;
        this.drag = 0.015f;
        this.wind = range(rng, -0.01f, 0.01f);
        this.spin = range(rng, -14.0f, 14.0f);
        this.spinDamping = 0.992f;
        this.turbulence = 0.008f;
        this.turbulenceFx = range(rng, 0.08f, 0.16f);
        this.turbulenceFy = range(rng, 0.07f, 0.14f);
    }

    private void fall(Random rng, float baseSize) {
        this.vx = range(rng, -0.05f, 0.05f) * baseSize * 1.4f;
        this.vy = -range(rng, 0.09f, 0.18f) * baseSize;
        this.size = Math.max(6.0f, baseSize);
        this.decay = range(rng, 0.0045f, 0.0065f);
        this.gravity = baseSize * 0.011f;
        this.drag = 0.012f;
        this.rotation = 0.0f;
        this.spin = range(rng, -5.0f, 5.0f);
        this.spinDamping = 0.995f;
        this.restitution = range(rng, 0.35f, 0.5f);
        this.bounded = true;
    }

    private static float range(Random rng, float min, float max) {
        return min + rng.nextFloat() * (max - min);
    }
}
