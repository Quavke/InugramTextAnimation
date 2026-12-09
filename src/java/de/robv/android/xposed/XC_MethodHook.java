package de.robv.android.xposed;

import java.lang.reflect.Member;

public abstract class XC_MethodHook {
    public int priority = 50;

    public XC_MethodHook() {
        this.priority = 50;
    }

    public XC_MethodHook(int priority) {
        this.priority = priority;
    }

    public static class MethodHookParam {
        public Member method;
        public Object thisObject;
        public Object[] args;
        private Object result = null;
        private Throwable throwable = null;
        public boolean returnEarly = false;

        public Object getResult() {
            return result;
        }

        public void setResult(Object result) {
            this.result = result;
            this.returnEarly = true;
        }

        public Throwable getThrowable() {
            return throwable;
        }

        public void setThrowable(Throwable throwable) {
            this.throwable = throwable;
            this.returnEarly = true;
        }

        public boolean hasThrowable() {
            return throwable != null;
        }
    }

    public static class Unhook {
        private final Member hookMethod;
        private final XC_MethodHook callback;
        public Runnable unhookAction;

        public Unhook(Member hookMethod, XC_MethodHook callback) {
            this.hookMethod = hookMethod;
            this.callback = callback;
        }

        public Member getHookedMethod() {
            return hookMethod;
        }

        public XC_MethodHook getCallback() {
            return callback;
        }

        public void unhook() {
            if (unhookAction != null) {
                try {
                    unhookAction.run();
                } catch (Throwable ignored) {
                }
                unhookAction = null;
            }
        }
    }

    protected void beforeHookedMethod(MethodHookParam param) throws Throwable {}

    protected void afterHookedMethod(MethodHookParam param) throws Throwable {}
}
