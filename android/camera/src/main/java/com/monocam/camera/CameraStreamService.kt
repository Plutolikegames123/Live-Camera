package com.monocam.camera

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat

/**
 * Keeps the authorized camera streaming session alive when the display dims or
 * goes black using Android's supported FOREGROUND_SERVICE_TYPE_CAMERA channel.
 * Android privacy indicators and this notification remain visible at all times.
 */
class CameraStreamService : Service() {

    companion object {
        const val CHANNEL_ID = "monocam_camera_stream"
        const val NOTIFICATION_ID = 1001
        const val ACTION_START = "com.monocam.camera.START_STREAM"
        const val ACTION_STOP = "com.monocam.camera.STOP_STREAM"
        const val EXTRA_CAMERA_ID = "camera_id"
        var onStopRequested: (() -> Unit)? = null
    }

    private var wakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            onStopRequested?.invoke()
            stopSelfCleanly()
            return START_NOT_STICKY
        }

        val cameraId = intent?.getStringExtra(EXTRA_CAMERA_ID) ?: "000000"
        createNotificationChannel()
        val notification = buildNotification(cameraId)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }

        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        if (wakeLock == null) {
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "MonoCam:CameraWakeLock")
            wakeLock?.acquire(6 * 60 * 60 * 1000L)
        }

        return START_STICKY
    }

    override fun onDestroy() {
        stopSelfCleanly()
        super.onDestroy()
    }

    private fun stopSelfCleanly() {
        try {
            if (wakeLock?.isHeld == true) {
                wakeLock?.release()
            }
        } catch (_: Exception) {
        }
        wakeLock = null
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Camera Streaming Active",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Visible while MonoCam Camera is streaming to an authorized Viewer."
            }
            val manager = getSystemService(NotificationManager::class.java)
            manager.createNotificationChannel(channel)
        }
    }

    private fun buildNotification(cameraId: String): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )

        val stopIntent = PendingIntent.getService(
            this,
            1,
            Intent(this, CameraStreamService::class.java).apply { action = ACTION_STOP },
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("CAMERA ACTIVE • ID $cameraId")
            .setContentText("Live stream active. Tap Stop Camera anytime.")
            .setSmallIcon(android.R.drawable.ic_menu_camera)
            .setOngoing(true)
            .setContentIntent(openIntent)
            .addAction(android.R.drawable.ic_media_pause, "STOP CAMERA", stopIntent)
            .build()
    }
}
