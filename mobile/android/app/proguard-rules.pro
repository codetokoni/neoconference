# MediaPipe (Video Effects). Its native half finds these Java classes and
# fields by name, and its results are protocol buffers read by reflection;
# the library ships no rules of its own.
-keep class com.google.mediapipe.** { *; }
-keep class com.google.protobuf.** { *; }
# Its logger looks for itself on the stack by name. Renamed, no model starts,
# and only in a release build: "no caller found on the stack".
-keep class com.google.common.flogger.** { *; }
# Named by its desktop and annotation-only parts, absent on Android.
-dontwarn com.google.mediapipe.proto.**
-dontwarn javax.lang.model.**
-dontwarn autovalue.shaded.**
-dontwarn com.google.auto.value.**
