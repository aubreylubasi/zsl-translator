package zm.aubreylubasi.zsl;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Locale;

/**
 * Speech to text for the web app ("Listen" and "Learn from TV").
 *
 * The app has no internet permission. By default it uses the phone's
 * ON-DEVICE recogniser (Android 12+), so the sound never leaves the phone.
 * If a phone has no on-device recogniser, the web app asks the person before
 * it uses the normal one, which may send the sound to Google.
 * No sound is ever recorded or saved by this app: only the words come back.
 *
 * The recogniser stops after each sentence, so it is restarted until stop().
 * Messages to the page: window.__zslSpeech({type, text, code, msg})
 *   type = "partial" (words so far), "final" (sentence done), "state", "error"
 */
class SpeechBridge implements RecognitionListener {
    static final int REQ_AUDIO = 3;

    private final Activity act;
    private final WebView web;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private SpeechRecognizer rec;
    private String kind = null;        // "device" or "standard" while listening
    private String pendingKind = null; // waiting for the microphone permission
    private String lang;
    private boolean triedFallbackLang = false;
    private int errorsInARow = 0;

    SpeechBridge(Activity act, WebView web) {
        this.act = act;
        this.web = web;
        String tag = Locale.getDefault().toLanguageTag();
        this.lang = tag.startsWith("en") ? tag : "en-US";
    }

    /** "device", "standard" (only a recogniser that may use the internet) or "none". */
    @JavascriptInterface
    public String status() {
        if (Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(act)) return "device";
        if (SpeechRecognizer.isRecognitionAvailable(act)) return "standard";
        return "none";
    }

    @JavascriptInterface
    public void start(final String which) {
        ui.post(() -> {
            String k = "standard".equals(which) ? "standard" : "device";
            if (act.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                pendingKind = k;
                act.requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_AUDIO);
                return;
            }
            begin(k);
        });
    }

    @JavascriptInterface
    public void stop() {
        ui.post(this::end);
    }

    void onPermission(int[] results) {
        String k = pendingKind;
        pendingKind = null;
        if (k == null) return;
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) begin(k);
        else send("error", null, 9, "no-permission");
    }

    private void begin(String k) {
        end(false);
        if ("device".equals(k)) {
            if (Build.VERSION.SDK_INT < 31 || !SpeechRecognizer.isOnDeviceRecognitionAvailable(act)) {
                send("error", null, -1, "no-device-recogniser");
                return;
            }
            rec = SpeechRecognizer.createOnDeviceSpeechRecognizer(act);
        } else {
            rec = SpeechRecognizer.createSpeechRecognizer(act);
        }
        rec.setRecognitionListener(this);
        kind = k;
        errorsInARow = 0;
        listen();
        send("state", "listening", 0, k);
    }

    private void end() { end(true); }

    private void end(boolean tell) {
        kind = null;
        if (rec != null) {
            try { rec.cancel(); } catch (RuntimeException ignored) { }
            rec.destroy();
            rec = null;
            if (tell) send("state", "stopped", 0, null);
        }
    }

    private Intent intent() {
        Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang);
        i.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
        i.putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true);
        i.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
        return i;
    }

    private void listen() {
        if (rec == null || kind == null) return;
        try {
            rec.startListening(intent());
        } catch (RuntimeException e) {
            send("error", null, -2, e.getMessage());
        }
    }

    private void again(long delayMs) {
        ui.postDelayed(() -> { if (kind != null) listen(); }, delayMs);
    }

    private void send(String type, String text, int code, String msg) {
        JSONObject o = new JSONObject();
        try {
            o.put("type", type);
            if (text != null) o.put("text", text);
            o.put("code", code);
            if (msg != null) o.put("msg", msg);
        } catch (JSONException ignored) { }
        final String js = "window.__zslSpeech && window.__zslSpeech(" + o + ")";
        ui.post(() -> web.evaluateJavascript(js, null));
    }

    private static String first(Bundle b) {
        if (b == null) return null;
        ArrayList<String> list = b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        return list == null || list.isEmpty() ? null : list.get(0);
    }

    // ---- RecognitionListener ----

    @Override public void onPartialResults(Bundle b) {
        String t = first(b);
        if (t != null && !t.isEmpty()) send("partial", t, 0, null);
    }

    @Override public void onResults(Bundle b) {
        errorsInARow = 0;
        String t = first(b);
        if (t != null && !t.isEmpty()) send("final", t, 0, null);
        again(100);
    }

    @Override public void onError(int error) {
        if (kind == null) return;
        // the chosen English variant has no offline model: try plain US English once
        if ((error == SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED || error == SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE)
                && !triedFallbackLang && !"en-US".equals(lang)) {
            triedFallbackLang = true;
            lang = "en-US";
            again(200);
            return;
        }
        if (error == SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE && Build.VERSION.SDK_INT >= 33) {
            try { rec.triggerModelDownload(intent()); } catch (RuntimeException ignored) { }
            send("error", null, error, "downloading-language");
            end();
            return;
        }
        if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS || error == SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED
                || error == SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE) {
            send("error", null, error, "fatal");
            end();
            return;
        }
        // silence or nothing understood: normal during a broadcast, just listen again
        if (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) {
            again(100);
            return;
        }
        // busy or a hiccup: keep listening, slowing down if it keeps failing
        errorsInARow++;
        if (errorsInARow > 20) {
            send("error", null, error, "gave-up");
            end();
            return;
        }
        if (error == SpeechRecognizer.ERROR_CLIENT || error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY) {
            String k = kind;
            ui.postDelayed(() -> { if (kind != null && k.equals(kind)) begin(k); }, 400);
            return;
        }
        send("error", null, error, "retrying");
        again(Math.min(2000, 100L * errorsInARow));
    }

    @Override public void onReadyForSpeech(Bundle b) { }
    @Override public void onBeginningOfSpeech() { }
    @Override public void onRmsChanged(float rms) { }
    @Override public void onBufferReceived(byte[] buf) { }
    @Override public void onEndOfSpeech() { }
    @Override public void onEvent(int type, Bundle b) { }

    void destroy() { end(); }
}
