package io.github.jagjagyt.daigakunote;

import android.content.Intent;
import android.net.Uri;
import android.content.ClipData;
import android.os.Bundle;
import androidx.core.content.IntentCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // このアプリ専用のプラグインは super.onCreate より前に登録する
        registerPlugin(DavHttpPlugin.class);
        registerPlugin(SaveFilePlugin.class);
        sharedToView(getIntent());
        forgetRestoredFile(savedInstanceState);
        super.onCreate(savedInstanceState);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        sharedToView(intent);
        super.onNewIntent(intent);
    }

    /**
     * 共有(送る)で渡された .goodnotes を、「開く」と同じ形(ACTION_VIEW + content:// の住所)に直す。
     * Capacitor の App プラグインは「開く」だけを appUrlOpen として画面に渡すため(js/native.js の onOpenFile)。
     * 読む許可は受け取ったときに付いているので、形を直しても読める。
     */
    private void sharedToView(Intent intent) {
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) return;
        Uri stream = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri.class);
        // EXTRA_STREAM を付けず、ClipData にだけ入れて渡すアプリもある
        ClipData clip = intent.getClipData();
        if (stream == null && clip != null && clip.getItemCount() > 0) stream = clip.getItemAt(0).getUri();
        if (stream == null || !"content".equals(stream.getScheme())) return;
        intent.setAction(Intent.ACTION_VIEW);
        intent.setData(stream);
    }

    /**
     * .goodnotes を開いて起動したあと、履歴(最近使ったアプリ)から開き直したり、裏で終わったあとに作り直されたりすると、
     * OS は最初に起動したときの intent をもう一度渡してくる。そのままだと、同じノートがまた取り込まれる
     * (Capacitor は起動の intent を appUrlOpen として画面に渡すため)。
     * ファイルの住所(content:// と file://)のときだけ外す。ログインから戻る住所はそのまま。
     */
    private void forgetRestoredFile(Bundle savedInstanceState) {
        Intent intent = getIntent();
        if (intent == null) return;
        Uri data = intent.getData();
        if (data == null) return;
        String scheme = data.getScheme();
        if (!"content".equals(scheme) && !"file".equals(scheme)) return;
        boolean fromHistory = (intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0;
        if (fromHistory || savedInstanceState != null) intent.setData(null);
    }
}
