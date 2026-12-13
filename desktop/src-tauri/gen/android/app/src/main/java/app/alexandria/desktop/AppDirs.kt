package app.alexandria.desktop

import android.content.Context
import java.io.File

/**
 * The folder Rust keeps settings.json in and hands files over through (update.json,
 * notify.json, recording.on, widget.json). Tauri's app_config_dir on Android is the app's
 * data folder itself (seen on the emulator: /data/user/0/<package>/update.json), not
 * <dataDir>/<package> as the Kotlin side used to assume, so nothing Rust wrote was ever seen.
 * Should a later Tauri add the package name, the folder that holds settings.json wins.
 */
object AppDirs {
  fun config(ctx: Context): File {
    val data = ctx.dataDir
    val nested = File(data, ctx.packageName)
    return if (!File(data, "settings.json").exists() && File(nested, "settings.json").exists()) nested else data
  }
}
