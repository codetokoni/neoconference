import com.android.build.api.instrumentation.AsmClassVisitorFactory
import com.android.build.api.instrumentation.ClassContext
import com.android.build.api.instrumentation.ClassData
import com.android.build.api.instrumentation.FramesComputationMode
import com.android.build.api.instrumentation.InstrumentationParameters
import com.android.build.api.instrumentation.InstrumentationScope
import java.util.Properties
import org.objectweb.asm.ClassVisitor
import org.objectweb.asm.MethodVisitor
import org.objectweb.asm.Opcodes

plugins {
    id("com.android.application")
    id("kotlin-android")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
    // Group calls ring a closed app through Firebase Cloud Messaging. The
    // project's client config is google-services.json beside this file.
    id("com.google.gms.google-services")
    id("com.google.firebase.crashlytics")
}

// Release signing credentials.
//
// key.properties and the keystore it points at are deliberately absent from
// source control, and the keystore lives outside this repository entirely.
// A checkout without them still builds debug and profile; only `release`
// needs them, and it says so plainly rather than quietly falling back to the
// debug key and producing an unshippable APK that looks fine.
val keystoreProperties = Properties().apply {
    val file = rootProject.file("key.properties")
    if (file.exists()) file.inputStream().use { load(it) }
}
val hasReleaseKeystore = keystoreProperties.getProperty("storeFile") != null

android {
    namespace = "app.neoconference"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        // flutter_local_notifications (the incoming-call notification) needs it.
        isCoreLibraryDesugaringEnabled = true
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = JavaVersion.VERSION_17.toString()
    }

    defaultConfig {
        // TODO: Specify your own unique Application ID (https://developer.android.com/studio/build/application-id.html).
        applicationId = "app.neoconference"
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        versionCode = flutter.versionCode
        versionName = flutter.versionName
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    signingConfigs {
        if (hasReleaseKeystore) {
            create("release") {
                storeFile = file(keystoreProperties.getProperty("storeFile"))
                storePassword = keystoreProperties.getProperty("storePassword")
                keyAlias = keystoreProperties.getProperty("keyAlias")
                keyPassword = keystoreProperties.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        debug {
            // Signed with the release key when one is available, so a debug
            // build installs over a release build instead of forcing an
            // uninstall — which would sign the tester out and destroy the
            // very session being investigated.
            if (hasReleaseKeystore) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
        release {
            if (hasReleaseKeystore) {
                signingConfig = signingConfigs.getByName("release")
            } else {
                // Better a loud failure than an APK signed with the debug key:
                // that one installs, runs, and then cannot be updated by a
                // properly signed build, and its certificate would not match
                // the App Links assetlinks.json either.
                logger.warn(
                    "WARNING: android/key.properties is missing. The release " +
                        "build will be signed with the debug key and must not " +
                        "be distributed."
                )
                signingConfig = signingConfigs.getByName("debug")
            }
        }
    }

    // One APK for every phone (the LW AppStore takes a single file per
    // version): `flutter build apk -P armOnly=true` leaves out the x86_64
    // libraries the WebRTC plugin ships for emulators — 16 MB no phone uses.
    // Emulator builds don't pass it, so the checks emulator is unaffected.
    if (project.hasProperty("armOnly")) {
        packaging {
            jniLibs {
                excludes += "lib/x86_64/**"
            }
        }
    }
}

/**
 * Video Effects sends nothing about anyone anywhere. MediaPipe's library, as
 * published, reports how often each model runs, with this app's name and
 * version, to Google. It has no switch for it, but it does have a logger that
 * does nothing (TasksStatsDummyLogger, for tests), so its factory is pointed
 * at that one as the app is built.
 *
 * EffectsPrivacyTest checks it in the built app.
 */
abstract class NoMediaPipeReports : AsmClassVisitorFactory<InstrumentationParameters.None> {
    override fun isInstrumentable(classData: ClassData) =
        classData.className == "com.google.mediapipe.tasks.core.logging.TasksStatsLoggerFactory"

    override fun createClassVisitor(classContext: ClassContext, nextClassVisitor: ClassVisitor): ClassVisitor =
        object : ClassVisitor(Opcodes.ASM9, nextClassVisitor) {
            override fun visitMethod(access: Int, name: String?, descriptor: String?, signature: String?, exceptions: Array<out String>?): MethodVisitor =
                object : MethodVisitor(Opcodes.ASM9, super.visitMethod(access, name, descriptor, signature, exceptions)) {
                    override fun visitMethodInsn(opcode: Int, owner: String, name: String, descriptor: String, isInterface: Boolean) {
                        val real = "TasksStatsProtoLogger"
                        val quiet = "TasksStatsDummyLogger"
                        super.visitMethodInsn(opcode, owner.replace(real, quiet), name, descriptor.replace(real, quiet), isInterface)
                    }
                }
        }
}

androidComponents {
    onVariants { variant ->
        variant.instrumentation.transformClassesWith(NoMediaPipeReports::class.java, InstrumentationScope.ALL) {}
        variant.instrumentation.setAsmFramesComputationMode(FramesComputationMode.COPY_FRAMES)
    }
}

flutter {
    source = "../.."
}

dependencies {
    // Records crashes inside native code (WebRTC) too. The Flutter plugin
    // brings only the Java half, so the app closing while joining a meeting
    // (third_party/flutter_webrtc/LOCAL_CHANGES.md) showed as no crash at all.
    // Same Firebase version as the plugins.
    implementation(platform("com.google.firebase:firebase-bom:${rootProject.project(":firebase_core").property("FirebaseSDKVersion")}"))
    implementation("com.google.firebase:firebase-crashlytics-ndk")
    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.4")
    // Video Effects finds the person and the face on the phone itself
    // (THIRD_PARTY_EFFECTS.md). Not 0.10.14: that one has no x86_64 library,
    // so it could not run on the checks emulator.
    implementation("com.google.mediapipe:tasks-vision:0.10.29")
    // The WebRTC classes the effects work on. compileOnly: the library itself
    // comes with flutter_webrtc, which also decides its version.
    compileOnly("io.github.webrtc-sdk:android:150.7871.01")

    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    androidTestCompileOnly("io.github.webrtc-sdk:android:150.7871.01")
}
