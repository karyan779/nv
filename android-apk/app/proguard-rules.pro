# Keep JavascriptInterface bridge methods intact during R8/ProGuard shrinking
-keepclassmembers class site.ttak.movierecap.BlobDownloadBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keepclassmembers class site.ttak.movierecap.OnDeviceRenderBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keepattributes JavascriptInterface
-keepattributes *Annotation*
