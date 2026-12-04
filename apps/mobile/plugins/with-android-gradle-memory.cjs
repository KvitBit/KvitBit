"use strict";

const { AndroidConfig, withGradleProperties } = require("expo/config-plugins");

module.exports = (config) =>
  withGradleProperties(config, (mod) => {
    // R8 exhausted the Expo template's 512 MiB metaspace cap in the signed APK build.
    mod.modResults = AndroidConfig.BuildProperties.updateAndroidBuildProperty(
      mod.modResults,
      "org.gradle.jvmargs",
      "-Xmx4096m -XX:MaxMetaspaceSize=1024m",
    );
    return mod;
  });
