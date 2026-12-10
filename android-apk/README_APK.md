# TTAK MOVIE RECAP — Android APK Build Guide

ဤ `android-apk/` ဖိုဒါသည် မူရင်း Website Source Code ဖိုင်များကို **တစ်ခုမျှ မပြင်ဆင်ဘဲ** သီးသန့် Android APK ထုတ်ပေးနိုင်ရန် ဖန်တီးထားသော Native Kotlin WebView Project ဖြစ်ပါသည်။

## ပါဝင်သော Feature များ
- **⚡ Parallel Phone CPU Workers & Fast MP4 Stitcher**: ဖုန်း CPU Core များပေါ်တွင် Workers 2x–4x တစ်ပြိုင်နက် Run ပြီး Video Render နှင့် Part ပေါင်းခြင်း (Part 1 + Part 2 + Part 3...) ကို သာမန်ထက် ၂–၃ ဆ ပိုမြန်အောင် ထုတ်ပေးနိုင်သည်။
- **🛡️ Background Foreground Service + CPU WakeLock**: Render သို့မဟုတ် Part Run နေစဉ် ဖုန်း Screen ပိတ်သွားလျှင် / အခြား App ပြောင်းသုံးလျှင် မပိတ်သွားစေရန် Background Service နှင့် Status Bar Progress Notification ထည့်သွင်းထားပြီး Battery Exemption ကိုလည်း ၁ ချက်တည်း ဖွင့်နိုင်သည်။
- **Firebase Google Sign-In Popup Support**: Clean Chrome User-Agent + Multi-window Popup Dialog ကြောင့် Google Login 403 Error မတက်ဘဲ ပုံမှန်အတိုင်း ဝင်ရောက်နိုင်သည်။
- **Chunked MP4 Blob & R2 Download Bridge**: Website မှ ထုတ်ပေးသော `blob:` MP4 ဖိုင်များ၊ `.srt` စာတန်းထိုးများနှင့် Thumbnail PNG များကို ဖုန်း၏ `Downloads/TTAK_Recap/` ဖိုဒါထဲသို့ တိုက်ရိုက်သိမ်းဆည်းပေးသည်။
- **Video / Audio / Image Upload Picker**: Android System File Picker ဖြင့် ဗီဒီယို၊ အသံနှင့် ငွေလွှဲပြေစာပုံများ တိုက်ရိုက်တင်နိုင်သည်။
- **Branded Splash Screen, Smart Back Button & Offline URL Switcher**: အင်တာနက်ပြတ်လျှင် Retry Screen ပေါ်ပြီး လိုအပ်ပါက Custom Domain (`https://ttakb.site` စသည်) သို့ App ထဲမှလည်း ပြောင်းလဲနိုင်သည်။

---

## နည်းလမ်း (၁) — ကွန်ပျူတာ / Android Studio မလိုဘဲ GitHub Actions ဖြင့် APK ထုတ်ယူနည်း (အလွယ်ဆုံး)

1. ဤ Project ကို သင့် GitHub Repository သို့ Push လုပ်ပါ။
2. GitHub Repository ၏ **Actions** tab သို့ ဝင်ပါ။
3. ဘယ်ဘက်မှ **Build TTAK Android APK** ကို ရွေးပြီး **Run workflow** ခလုတ်ကို နှိပ်ပါ။
   - Default URL ကို လက်ရှိ Live Website ဖြစ်သော `https://ttakb.site` ဖြင့် သတ်မှတ်ထားပြီး၊ အခြား Domain ပြောင်းလိုပါက `app_url` အကွက်တွင် ရိုက်ထည့်နိုင်ပါသည်။
   - `build_type` တွင် `debug` (ဖုန်းတွင်ချက်ချင်း Install လုပ်ရန်) သို့မဟုတ် `release` ကို ရွေးပါ။
4. ၂ မိနစ်ခန့် စောင့်ပြီး Workflow ပြီးဆုံးသွားပါက အောက်ဘက် **Artifacts** တွင် **`TTAK-MOVIE-RECAP-APK`** ကို နှိပ်၍ `.apk` ဖိုင်ကို Download ချပြီး Android ဖုန်းတွင် တိုက်ရိုက် Install လုပ်နိုင်ပါပြီ။

---

## နည်းလမ်း (၂) — PC / Android Studio ဖြင့် Local Build ထုတ်နည်း

1. Android Studio ကို ဖွင့်ပြီး **Open** နှိပ်ကာ ဤ Project ထဲမှ `android-apk` ဖိုဒါကို ရွေးဖွင့်ပါ။
2. Gradle Sync ပြီးဆုံးသည်အထိ စောင့်ပါ။
3. Menu bar မှ **Build → Build Bundle(s) / APK(s) → Build APK(s)** ကို နှိပ်ပါ။
4. ထွက်လာသော APK ဖိုင်ကို `android-apk/app/build/outputs/apk/debug/app-debug.apk` တွင် ရယူနိုင်ပါသည်။

### Command Line ဖြင့် Custom URL ပြောင်း၍ Build ထုတ်လိုပါက
```bash
cd android-apk
gradle assembleDebug -PAPP_URL=https://ttakb.site
```

> **မှတ်ချက် (Google Sign-In)**: Custom Domain (`https://ttak.site` စသည်) ကို အသုံးပြုပါက Firebase Console → Authentication → Settings → Authorized domains ထဲတွင် ထို Domain ပါဝင်နေရန် လိုအပ်ပါသည်။
