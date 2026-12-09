package de.robv.android.xposed;

import java.lang.reflect.Member;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;

public class XposedBridge {
    public static final List<HookEntry> pendingHooks = new CopyOnWriteArrayList<>();
    public static volatile String lastError = null;

    public static class HookEntry {
        public Member method;
        public XC_MethodHook callback;
        public XC_MethodHook.Unhook unhook;

        public HookEntry(Member method, XC_MethodHook callback) {
            this.method = method;
            this.callback = callback;
        }

        public String getMethodName() {
            return method != null ? method.getName() : "";
        }

        public String getClassName() {
            return method != null && method.getDeclaringClass() != null
                    ? method.getDeclaringClass().getName()
                    : "";
        }

        public Member getMethod() {
            return method;
        }

        public XC_MethodHook getCallback() {
            return callback;
        }
    }

    public static XC_MethodHook.Unhook hookMethod(Member hookMethod, XC_MethodHook callback) {
        final HookEntry entry = new HookEntry(hookMethod, callback);
        pendingHooks.add(entry);

        XC_MethodHook.Unhook unhook = new XC_MethodHook.Unhook(hookMethod, callback);
        unhook.unhookAction = () -> pendingHooks.remove(entry);
        entry.unhook = unhook;
        return unhook;
    }

    public static Object callBefore(
            XC_MethodHook callback,
            Member method,
            Object thisObject,
            Object arg0) {
        return callBefore(callback, method, thisObject, arg0, null, null);
    }

    public static Object callBefore(
            XC_MethodHook callback,
            Member method,
            Object thisObject,
            Object arg0,
            Object arg1,
            Object arg2) {
        if (callback == null) {
            return arg0;
        }
        try {
            XC_MethodHook.MethodHookParam param = new XC_MethodHook.MethodHookParam();
            param.method = method;
            param.thisObject = thisObject;
            if (arg0 == null && arg1 == null && arg2 == null) {
                param.args = new Object[0];
            } else {
                param.args = new Object[] { arg0, arg1, arg2 };
            }
            callback.beforeHookedMethod(param);
            if (param.args != null && param.args.length > 0) {
                return param.args[0];
            }
        } catch (Throwable t) {
            lastError = "callBefore: " + t.toString();
            log(t);
        }
        return arg0;
    }

    public static void callAfter(
            XC_MethodHook callback,
            Member method,
            Object thisObject,
            Object arg0,
            Object result,
            Throwable t) {
        callAfter(callback, method, thisObject, arg0, null, null, result, t);
    }

    public static void callAfter(
            XC_MethodHook callback,
            Member method,
            Object thisObject,
            Object arg0,
            Object arg1,
            Object arg2,
            Object result,
            Throwable t) {
        if (callback == null) {
            return;
        }
        try {
            XC_MethodHook.MethodHookParam param = new XC_MethodHook.MethodHookParam();
            param.method = method;
            param.thisObject = thisObject;
            if (arg0 == null && arg1 == null && arg2 == null) {
                param.args = new Object[0];
            } else {
                param.args = new Object[] { arg0, arg1, arg2 };
            }
            if (t != null) {
                param.setThrowable(t);
            } else {
                param.setResult(result);
            }
            callback.afterHookedMethod(param);
        } catch (Throwable err) {
            lastError = "callAfter: " + err.toString();
            log(err);
        }
    }

    public static void log(String text) {
        System.out.println("[TextAnimation/Xposed] " + text);
    }

    public static void log(Throwable t) {
        if (t != null) {
            System.err.println("[TextAnimation/Xposed] " + t.getMessage());
            t.printStackTrace();
        }
    }
}
