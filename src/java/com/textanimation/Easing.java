package com.textanimation;

final class Easing {
    static final int COUNT = 6;
    private static final int LINEAR = 1;
    private static final int CUBIC = 2;
    private static final int BACK = 3;
    private static final int ELASTIC = 4;
    private static final int BOUNCE = 5;

    private Easing() {}

    static float apply(int type, float progress) {
        float t = Motion.clamp(progress);
        switch (type) {
            case LINEAR:
                return t;
            case CUBIC: {
                float inv = 1.0f - t;
                return 1.0f - inv * inv * inv;
            }
            case BACK: {
                float u = t - 1.0f;
                float c3 = 2.70158f;
                float c1 = 1.70158f;
                return 1.0f + c3 * u * u * u + c1 * u * u;
            }
            case ELASTIC:
                if (t <= 0.0f || t >= 1.0f) {
                    return t;
                }
                return (float) (Math.pow(2.0, -10.0 * t)
                        * Math.sin((t * 10.0 - 0.75) * 2.0943951023931953)
                        + 1.0);
            case BOUNCE:
                return bounce(t);
            default: {
                float inv = 1.0f - t;
                return 1.0f - inv * inv * inv * inv * inv;
            }
        }
    }

    private static float bounce(float t) {
        float n1 = 7.5625f;
        if (t < 1.0f / 2.75f) {
            return n1 * t * t;
        }
        if (t < 2.0f / 2.75f) {
            float u = t - 1.5f / 2.75f;
            return n1 * u * u + 0.75f;
        }
        if (t < 2.5f / 2.75f) {
            float u = t - 2.25f / 2.75f;
            return n1 * u * u + 0.9375f;
        }
        float u = t - 2.625f / 2.75f;
        return n1 * u * u + 0.984375f;
    }

    static float pop(int type, float progress) {
        int effective = (type == ELASTIC || type == BOUNCE) ? type : BACK;
        return Math.max(0.0f, apply(effective, progress));
    }

    static float spring(float progress) {
        float t = Motion.clamp(progress);
        float d = (float) (Math.exp(-4.5 * t) * Math.cos(5.4 * t));
        float end = (float) (Math.exp(-4.5) * Math.cos(5.4));
        return (1.0f - d) + end * t;
    }

    static float smooth(float progress) {
        float t = Motion.clamp(progress);
        return t * t * (3.0f - 2.0f * t);
    }
}
