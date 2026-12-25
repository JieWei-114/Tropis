package dev.tropis.app;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // First, so that a crash while the app starts is kept too.
        CrashReportsPlugin.install(this);
        registerPlugin(CrashReportsPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
