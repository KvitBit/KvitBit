#!/usr/bin/env bash
# Run only in a disposable checkout. Never reuse this Android tree for a release.
set -euo pipefail
cd "$(dirname "$0")/.."
export NODE_ENV=production
size=${1:?expected 100, 1000 or 10000}
case "$size" in 100|1000|10000) ;; *) exit 2 ;; esac
case "${2:-upgrade}" in
  upgrade) suffix="storage$size"; revisions=(1 2) ;;
  fresh) suffix="storage${size}fresh"; revisions=(2) ;;
  *) exit 2 ;;
esac
root=$PWD
out="$root/.expo/storage-benchmark"
mkdir -p "$out"
if [[ -e android || -L android ]]; then
  echo "Use a fresh checkout without android/" >&2
  exit 1
fi
# Park the generated project outside Expo's release path even after a failed build.
park_project() {
  if [[ -f "$root/android/.storage-benchmark" ]]; then
    mv "$root/android" "$out/project"
  fi
}
trap park_project EXIT
if [[ -f "$out/project/.storage-benchmark" ]]; then
  mv "$out/project" android
else
  bunx expo prebuild --platform android --no-install
  touch android/.storage-benchmark
fi
cd android
# Keep the Java namespace. Isolate both app data and signing from the installed app.
sed -i -E \
  -e "s/applicationId 'com\.kvitbit\.app(storage[0-9]+(fresh)?)?'/applicationId 'com.kvitbit.app$suffix'/" \
  -e 's/signingConfig signingConfigs.release$/signingConfig signingConfigs.debug/' \
  -e '/^    entryFile =/c\    entryFile = file("../../benchmark/index.ts")' app/build.gradle
id="com.kvitbit.app$suffix"
grep -Fq "applicationId '$id'" app/build.gradle
sed -i -E "s/\"com\.kvitbit\.app(storage[0-9]+(fresh)?)?\"/\"$id\"/g" app/google-services.json
sed -i 's/android:name="expo.modules.updates.ENABLED" android:value="true"/android:name="expo.modules.updates.ENABLED" android:value="false"/' app/src/main/AndroidManifest.xml
grep -q 'expo.modules.updates.ENABLED" android:value="false"' app/src/main/AndroidManifest.xml
module=app/src/main/java/com/kvitbit/app/KvitbitAppInfoModule.kt
if ! grep -q 'fun sampleStorage' "$module"; then
  sed -i '$d' "$module"
  cat ../benchmark/metrics.kt.inc >> "$module"
fi
for revision in "${revisions[@]}"; do
  sed -i -E "s/^        versionCode [0-9]+/        versionCode $size$revision/" app/build.gradle
  ./gradlew :app:assembleRelease -PreactNativeArchitectures=x86_64 --max-workers=2 --no-parallel
  cp app/build/outputs/apk/release/app-release.apk "$out/storage-$size-$revision${suffix#storage$size}.apk"
done
