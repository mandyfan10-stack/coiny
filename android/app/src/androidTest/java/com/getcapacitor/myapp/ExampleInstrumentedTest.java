package com.getcapacitor.myapp;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;

import android.content.Context;
import android.content.Intent;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.junit.Test;
import org.junit.runner.RunWith;

/**
 * Instrumented test, which will execute on an Android device.
 *
 * @see <a href="http://d.android.com/tools/testing">Testing documentation</a>
 */
@RunWith(AndroidJUnit4.class)
public class ExampleInstrumentedTest {

    @Test
    public void coinyHasTheExpectedLauncher() {
        Context appContext = InstrumentationRegistry.getInstrumentation().getTargetContext();

        assertEquals("com.coingram.chat", appContext.getPackageName());
        Intent launcher = appContext.getPackageManager().getLaunchIntentForPackage(appContext.getPackageName());
        assertNotNull(launcher);
        assertNotNull(launcher.getComponent());
        assertEquals("com.coingram.chat.MainActivity", launcher.getComponent().getClassName());
    }
}
