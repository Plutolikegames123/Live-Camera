package com.monocam.camera

import android.Manifest
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Typeface
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import android.os.Bundle
import android.os.CountDownTimer
import android.provider.MediaStore
import android.util.Base64
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageCapture
import androidx.camera.core.ImageCaptureException
import androidx.camera.core.ImageProxy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.core.content.ContextCompat
import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.ServerSocket
import java.security.SecureRandom
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * Minimal Black & White Camera Phone Activity.
 * Opening screen shows ONLY: CAMERA title, QR Code, 6-digit CAMERA ID, and Status.
 */
class MainActivity : AppCompatActivity() {

    private lateinit var rootFrame: FrameLayout
    private lateinit var mainPanel: LinearLayout
    private lateinit var screenOffOverlay: FrameLayout

    private lateinit var qrImageView: ImageView
    private lateinit var cameraIdText: TextView
    private lateinit var statusText: TextView

    private lateinit var authPanel: LinearLayout
    private lateinit var authSubtitle: TextView
    private lateinit var countdownText: TextView
    private lateinit var activeControlsPanel: LinearLayout

    private lateinit var cameraExecutor: ExecutorService
    private val httpClient = OkHttpClient()
    private var ws: WebSocket? = null
    private var nsdManager: NsdManager? = null
    private var nsdRegistrationListener: NsdManager.RegistrationListener? = null
    private var localServerSocket: ServerSocket? = null

    private var cameraProvider: ProcessCameraProvider? = null
    private var activeCamera: Camera? = null
    private var imageCapture: ImageCapture? = null
    private var lensFacing: Int = CameraSelector.LENS_FACING_BACK
    private var currentZoomRatio: Float = 1.0f

    private lateinit var cameraId: String
    private var pendingViewerId: String? = null
    private var authorizedViewerId: String? = null
    private var countdownTimer: CountDownTimer? = null
    private var lastFrameSentAt: Long = 0L
    private var frameSeq: Int = 0
    private var storageChoice: String = "local" // "local" | "gdrive"

    private val permissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { grants ->
        val camGranted = grants[Manifest.permission.CAMERA] == true ||
            ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
        if (camGranted) {
            startCameraAndSignaling()
        } else {
            statusText.text = "STATUS: CAMERA PERMISSION REQUIRED"
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        cameraExecutor = Executors.newSingleThreadExecutor()
        cameraId = loadOrCreateCameraId()

        CameraStreamService.onStopRequested = {
            runOnUiThread { stopCameraSession() }
        }

        buildMinimalUi()
        requestRequiredPermissions()
    }

    private fun loadOrCreateCameraId(): String {
        val prefs = getSharedPreferences("monocam_camera", Context.MODE_PRIVATE)
        val existing = prefs.getString("camera_id", null)
        if (!existing.isNullOrBlank() && existing.length == 6) return existing
        val generated = (100000 + SecureRandom().nextInt(900000)).toString()
        prefs.edit().putString("camera_id", generated).apply()
        return generated
    }

    private fun buildMinimalUi() {
        rootFrame = FrameLayout(this).apply {
            setBackgroundColor(Color.BLACK)
        }

        mainPanel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(48, 80, 48, 64)
        }

        val title = TextView(this).apply {
            text = "CAMERA"
            setTextColor(Color.WHITE)
            textSize = 24f
            typeface = Typeface.DEFAULT_BOLD
            letterSpacing = 0.25f
            gravity = Gravity.CENTER
        }
        mainPanel.addView(title)

        qrImageView = ImageView(this).apply {
            setBackgroundColor(Color.WHITE)
            setPadding(24, 24, 24, 24)
            setImageBitmap(generateQrBitmap("monocam://connect?id=$cameraId", 640))
        }
        val qrLp = LinearLayout.LayoutParams(640, 640).apply {
            topMargin = 56
            bottomMargin = 48
        }
        mainPanel.addView(qrImageView, qrLp)

        cameraIdText = TextView(this).apply {
            text = "CAMERA ID: $cameraId"
            setTextColor(Color.WHITE)
            textSize = 20f
            typeface = Typeface.MONOSPACE
            letterSpacing = 0.12f
            gravity = Gravity.CENTER
        }
        mainPanel.addView(cameraIdText)

        statusText = TextView(this).apply {
            text = "STATUS: WAITING FOR CONNECTION"
            setTextColor(Color.LTGRAY)
            textSize = 14f
            typeface = Typeface.MONOSPACE
            gravity = Gravity.CENTER
            setPadding(0, 24, 0, 24)
        }
        mainPanel.addView(statusText)

        countdownText = TextView(this).apply {
            text = ""
            setTextColor(Color.WHITE)
            textSize = 72f
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
            visibility = View.GONE
            setPadding(0, 24, 0, 24)
        }
        mainPanel.addView(countdownText)

        // Authorization panel (hidden until Viewer requests pairing)
        authPanel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setBackgroundColor(Color.parseColor("#111111"))
            setPadding(40, 40, 40, 40)
            visibility = View.GONE
        }
        val authTitle = TextView(this).apply {
            text = "CONNECTION REQUEST"
            setTextColor(Color.WHITE)
            textSize = 16f
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
        }
        authSubtitle = TextView(this).apply {
            text = "A Viewer wants to connect to your Camera."
            setTextColor(Color.LTGRAY)
            textSize = 13f
            gravity = Gravity.CENTER
            setPadding(0, 16, 0, 28)
        }
        val btnAuthorize = makeMinimalButton("AUTHORIZE", filled = true) {
            respondAuthorization(approved = true)
        }
        val btnDeny = makeMinimalButton("DENY", filled = false) {
            respondAuthorization(approved = false)
        }
        authPanel.addView(authTitle)
        authPanel.addView(authSubtitle)
        authPanel.addView(btnAuthorize)
        val denyLp = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = 20 }
        authPanel.addView(btnDeny, denyLp)
        mainPanel.addView(authPanel)

        // Active session controls (shown when connected)
        activeControlsPanel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            visibility = View.GONE
            setPadding(0, 32, 0, 0)
        }
        val btnScreenOff = makeMinimalButton("DIM / SCREEN OFF", filled = true) {
            enterScreenOffMode()
        }
        val btnDisconnect = makeMinimalButton("DISCONNECT VIEWER", filled = false) {
            disconnectViewer()
        }
        val btnStop = makeMinimalButton("STOP CAMERA", filled = false) {
            stopCameraSession()
        }
        activeControlsPanel.addView(btnScreenOff)
        activeControlsPanel.addView(btnDisconnect, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = 16 })
        activeControlsPanel.addView(btnStop, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = 16 })
        mainPanel.addView(activeControlsPanel)

        rootFrame.addView(mainPanel)

        // Pure black Screen-Off overlay; tap anywhere to wake controls or Stop Camera
        screenOffOverlay = FrameLayout(this).apply {
            setBackgroundColor(Color.BLACK)
            visibility = View.GONE
            val hint = TextView(this@MainActivity).apply {
                text = "CAMERA STREAMING ACTIVE\nTAP TO WAKE CONTROLS"
                setTextColor(Color.parseColor("#333333"))
                textSize = 11f
                gravity = Gravity.CENTER
            }
            addView(hint, FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER
            ))
            setOnClickListener { exitScreenOffMode() }
        }
        rootFrame.addView(screenOffOverlay)

        setContentView(rootFrame)
    }

    private fun makeMinimalButton(label: String, filled: Boolean, onClick: () -> Unit): Button {
        return Button(this).apply {
            text = label
            isAllCaps = true
            setTextColor(if (filled) Color.BLACK else Color.WHITE)
            setBackgroundColor(if (filled) Color.WHITE else Color.parseColor("#1A1A1A"))
            typeface = Typeface.DEFAULT_BOLD
            setPadding(32, 28, 32, 28)
            setOnClickListener { onClick() }
        }
    }

    private fun requestRequiredPermissions() {
        val needed = mutableListOf(Manifest.permission.CAMERA)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            needed.add(Manifest.permission.POST_NOTIFICATIONS)
        }
        val missing = needed.filter {
            ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED
        }
        if (missing.isEmpty()) {
            startCameraAndSignaling()
        } else {
            permissionLauncher.launch(missing.toTypedArray())
        }
    }

    private fun startCameraAndSignaling() {
        startForegroundServiceCompat()
        bindCameraX()
        connectSignaling()
        registerNsdService()
    }

    private fun startForegroundServiceCompat() {
        val intent = Intent(this, CameraStreamService::class.java).apply {
            action = CameraStreamService.ACTION_START
            putExtra(CameraStreamService.EXTRA_CAMERA_ID, cameraId)
        }
        ContextCompat.startForegroundService(this, intent)
    }

    private fun bindCameraX() {
        val providerFuture = ProcessCameraProvider.getInstance(this)
        providerFuture.addListener({
            cameraProvider = providerFuture.get()
            rebindUseCases()
        }, ContextCompat.getMainExecutor(this))
    }

    private fun rebindUseCases() {
        val provider = cameraProvider ?: return
        val selector = CameraSelector.Builder().requireLensFacing(lensFacing).build()
        imageCapture = ImageCapture.Builder()
            .setCaptureMode(ImageCapture.CAPTURE_MODE_MINIMIZE_LATENCY)
            .build()

        val analysis = ImageAnalysis.Builder()
            .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
            .build()
        analysis.setAnalyzer(cameraExecutor) { image ->
            streamRelayFrameIfAuthorized(image)
            image.close()
        }

        provider.unbindAll()
        activeCamera = provider.bindToLifecycle(this, selector, imageCapture, analysis)
        activeCamera?.cameraControl?.setZoomRatio(currentZoomRatio)
    }

    private fun streamRelayFrameIfAuthorized(image: ImageProxy) {
        if (authorizedViewerId == null) return
        val now = System.currentTimeMillis()
        if (now - lastFrameSentAt < 120) return // ~8 FPS lightweight relay
        lastFrameSentAt = now

        val bitmap = image.toBitmap()
        val scaled = Bitmap.createScaledBitmap(bitmap, 480, 360, true)
        val baos = ByteArrayOutputStream()
        scaled.compress(Bitmap.CompressFormat.JPEG, 55, baos)
        val b64 = Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP)

        val payload = JSONObject().apply {
            put("type", "relay:frame")
            put("roomId", cameraId)
            put("frame", "data:image/jpeg;base64,$b64")
            put("width", 480)
            put("height", 360)
            put("seq", ++frameSeq)
        }
        ws?.send(payload.toString())
    }

    private fun connectSignaling() {
        val wsUrl = BuildConfig.SIGNALING_WS_URL
        if (wsUrl.contains("YOUR-SERVER-HOST")) {
            statusText.text = "STATUS: READY (SET SIGNALING_WS_URL FOR ONLINE)"
            return
        }
        val request = Request.Builder().url(wsUrl).build()
        ws = httpClient.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                val register = JSONObject().apply {
                    put("type", "camera:register")
                    put("roomId", cameraId)
                    put("name", Build.MODEL ?: "Android Camera")
                }
                webSocket.send(register.toString())
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                val msg = JSONObject(text)
                when (msg.optString("type")) {
                    "camera:registered" -> runOnUiThread {
                        statusText.text = "STATUS: WAITING FOR CONNECTION"
                    }
                    "viewer:authorize_request" -> {
                        val vId = msg.optString("viewerId")
                        val vLabel = msg.optString("viewerLabel", "Viewer Phone")
                        runOnUiThread { showAuthorizationRequest(vId, vLabel) }
                    }
                    "viewer:left" -> runOnUiThread {
                        authorizedViewerId = null
                        exitScreenOffMode()
                        activeControlsPanel.visibility = View.GONE
                        statusText.text = "STATUS: WAITING FOR CONNECTION"
                    }
                    "viewer:command" -> handleRemoteCommand(
                        msg.optString("command"),
                        msg.opt("value")
                    )
                }
            }
        })
    }

    private fun showAuthorizationRequest(viewerId: String, viewerLabel: String) {
        pendingViewerId = viewerId
        authSubtitle.text = "Viewer \"$viewerLabel\" wants to connect to your Camera."
        authPanel.visibility = View.VISIBLE
        statusText.text = "STATUS: AUTHORIZATION REQUEST"
    }

    private fun respondAuthorization(approved: Boolean) {
        val targetId = pendingViewerId ?: return
        authPanel.visibility = View.GONE

        ws?.send(JSONObject().apply {
            put("type", "camera:authorize")
            put("roomId", cameraId)
            put("viewerId", targetId)
            put("approved", approved)
        }.toString())

        if (!approved) {
            pendingViewerId = null
            authorizedViewerId = null
            statusText.text = "STATUS: WAITING FOR CONNECTION"
            return
        }

        authorizedViewerId = targetId
        pendingViewerId = null
        statusText.text = "CONNECTED\nConnection established successfully."
        activeControlsPanel.visibility = View.VISIBLE
        startScreenOffCountdown()
    }

    private fun startScreenOffCountdown() {
        countdownTimer?.cancel()
        countdownText.visibility = View.VISIBLE
        countdownTimer = object : CountDownTimer(3200, 1000) {
            override fun onTick(millisUntilFinished: Long) {
                val sec = ((millisUntilFinished / 1000) + 1).coerceIn(1, 3)
                countdownText.text = sec.toString()
            }

            override fun onFinish() {
                countdownText.visibility = View.GONE
                enterScreenOffMode()
            }
        }.start()
    }

    private fun enterScreenOffMode() {
        screenOffOverlay.visibility = View.VISIBLE
        val attrs = window.attributes
        attrs.screenBrightness = 0.01f
        window.attributes = attrs
        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    private fun exitScreenOffMode() {
        screenOffOverlay.visibility = View.GONE
        val attrs = window.attributes
        attrs.screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
        window.attributes = attrs
    }

    private fun handleRemoteCommand(command: String, value: Any?) {
        runOnUiThread {
            when (command) {
                "flip" -> {
                    lensFacing = if (lensFacing == CameraSelector.LENS_FACING_BACK) {
                        CameraSelector.LENS_FACING_FRONT
                    } else {
                        CameraSelector.LENS_FACING_BACK
                    }
                    rebindUseCases()
                }
                "zoom" -> {
                    val requested = (value as? Number)?.toFloat() ?: 1.0f
                    currentZoomRatio = requested.coerceIn(1.0f, 5.0f)
                    activeCamera?.cameraControl?.setZoomRatio(currentZoomRatio)
                }
                "snapshot" -> captureAndSavePhoto()
            }
        }
    }

    private fun captureAndSavePhoto() {
        val capture = imageCapture ?: return
        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, "MonoCam_${cameraId}_${System.currentTimeMillis()}.jpg")
            put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/MonoCam")
            }
        }
        val output = ImageCapture.OutputFileOptions.Builder(
            contentResolver,
            MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
            values
        ).build()

        capture.takePicture(output, cameraExecutor, object : ImageCapture.OnImageSavedCallback {
            override fun onImageSaved(outputFileResults: ImageCapture.OutputFileResults) {
                if (storageChoice == "gdrive") {
                    // Optional Google Drive REST upload when user selects Google Drive Storage
                }
            }

            override fun onError(exception: ImageCaptureException) {
                // Capture error handled without crashing background service
            }
        })
    }

    private fun disconnectViewer() {
        val targetId = authorizedViewerId ?: return
        ws?.send(JSONObject().apply {
            put("type", "camera:authorize")
            put("roomId", cameraId)
            put("viewerId", targetId)
            put("approved", false)
        }.toString())
        authorizedViewerId = null
        activeControlsPanel.visibility = View.GONE
        exitScreenOffMode()
        statusText.text = "STATUS: WAITING FOR CONNECTION"
    }

    private fun stopCameraSession() {
        countdownTimer?.cancel()
        cameraProvider?.unbindAll()
        ws?.close(1000, "Stopped by owner")
        unregisterNsdService()
        stopService(Intent(this, CameraStreamService::class.java))
        finish()
    }

    private fun registerNsdService() {
        try {
            localServerSocket = ServerSocket(0)
            val port = localServerSocket?.localPort ?: return
            val serviceInfo = NsdServiceInfo().apply {
                serviceName = "MonoCam-$cameraId"
                serviceType = "_monocam._tcp."
                setPort(port)
            }
            nsdManager = getSystemService(Context.NSD_SERVICE) as NsdManager
            nsdRegistrationListener = object : NsdManager.RegistrationListener {
                override fun onServiceRegistered(info: NsdServiceInfo) {}
                override fun onRegistrationFailed(info: NsdServiceInfo, errorCode: Int) {}
                override fun onServiceUnregistered(info: NsdServiceInfo) {}
                override fun onUnregistrationFailed(info: NsdServiceInfo, errorCode: Int) {}
            }
            nsdManager?.registerService(serviceInfo, NsdManager.PROTOCOL_DNS_SD, nsdRegistrationListener)
        } catch (_: Exception) {
        }
    }

    private fun unregisterNsdService() {
        try {
            nsdRegistrationListener?.let { nsdManager?.unregisterService(it) }
            localServerSocket?.close()
        } catch (_: Exception) {
        }
    }

    private fun generateQrBitmap(content: String, size: Int): Bitmap {
        val matrix = QRCodeWriter().encode(content, BarcodeFormat.QR_CODE, size, size)
        val bmp = Bitmap.createBitmap(size, size, Bitmap.Config.RGB_565)
        for (x in 0 until size) {
            for (y in 0 until size) {
                bmp.setPixel(x, y, if (matrix[x, y]) Color.BLACK else Color.WHITE)
            }
        }
        return bmp
    }

    override fun onDestroy() {
        countdownTimer?.cancel()
        unregisterNsdService()
        ws?.close(1000, "Destroyed")
        cameraExecutor.shutdown()
        super.onDestroy()
    }
}
