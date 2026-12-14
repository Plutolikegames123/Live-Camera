package com.monocam.viewer

import android.Manifest
import android.bluetooth.BluetoothManager
import android.content.ContentValues
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Typeface
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.text.InputType
import android.util.Base64
import android.view.Gravity
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import com.google.zxing.BinaryBitmap
import com.google.zxing.MultiFormatReader
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.common.HybridBinarizer
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * Minimal Black & White Viewer Phone Activity.
 * - No own Camera ID generated on Viewer.
 * - Connection modes: ONLINE, WI-FI / HOTSPOT, BLUETOOTH (with honest bandwidth guidance).
 * - Method 1: Enter Camera ID + Connect; Method 2: Scan QR Code.
 * - Live screen with 7 controls: Take Photo, Flip, Zoom In, Zoom Out, Fullscreen, Save Photo, Disconnect.
 */
class MainActivity : AppCompatActivity() {

    private lateinit var rootFrame: FrameLayout
    private lateinit var connectPanel: LinearLayout
    private lateinit var livePanel: FrameLayout
    private lateinit var qrScannerPanel: FrameLayout
    private lateinit var qrPreviewView: PreviewView

    private lateinit var cameraIdInput: EditText
    private lateinit var connectionModeLabel: TextView
    private lateinit var statusMessage: TextView
    private lateinit var retryButton: Button

    private lateinit var videoImageView: ImageView
    private lateinit var metaHeader: TextView
    private lateinit var locationStrip: TextView
    private lateinit var controlsBar: LinearLayout

    private val httpClient = OkHttpClient()
    private var ws: WebSocket? = null
    private lateinit var qrExecutor: ExecutorService
    private var qrCameraProvider: ProcessCameraProvider? = null

    private var connectionType: String = "ONLINE"
    private var targetCameraId: String = ""
    private var targetCameraName: String = ""
    private var currentZoom: Float = 1.0f
    private var isFullscreen: Boolean = false
    private var lastBitmap: Bitmap? = null
    private var storageChoice: String = "local" // "local" | "gdrive"

    private var nsdManager: NsdManager? = null
    private var nsdDiscoveryListener: NsdManager.DiscoveryListener? = null

    private val cameraScanPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) startQrScannerCamera()
        else statusMessage.text = "CAMERA PERMISSION NEEDED TO SCAN QR"
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        qrExecutor = Executors.newSingleThreadExecutor()
        buildMinimalUi()
    }

    private fun buildMinimalUi() {
        rootFrame = FrameLayout(this).apply { setBackgroundColor(Color.BLACK) }

        // --- OPENING / CONNECT PANEL ---
        connectPanel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(48, 72, 48, 48)
        }

        val title = TextView(this).apply {
            text = "VIEWER"
            setTextColor(Color.WHITE)
            textSize = 24f
            typeface = Typeface.DEFAULT_BOLD
            letterSpacing = 0.25f
            gravity = Gravity.CENTER
        }
        val subtitle = TextView(this).apply {
            text = "CONNECT TO CAMERA"
            setTextColor(Color.LTGRAY)
            textSize = 13f
            typeface = Typeface.MONOSPACE
            gravity = Gravity.CENTER
            setPadding(0, 8, 0, 32)
        }
        connectPanel.addView(title)
        connectPanel.addView(subtitle)

        val modeTitle = TextView(this).apply {
            text = "CHOOSE CONNECTION"
            setTextColor(Color.GRAY)
            textSize = 11f
            typeface = Typeface.MONOSPACE
            setPadding(0, 0, 0, 12)
        }
        connectPanel.addView(modeTitle)

        val modeRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
        }
        val btnOnline = makeSmallModeButton("ONLINE") { selectConnectionType("ONLINE") }
        val btnWifi = makeSmallModeButton("WI-FI / HOTSPOT") { selectConnectionType("WI-FI / HOTSPOT") }
        val btnBt = makeSmallModeButton("BLUETOOTH") { selectConnectionType("BLUETOOTH") }
        modeRow.addView(btnOnline, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        modeRow.addView(btnWifi, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply { leftMargin = 8 })
        modeRow.addView(btnBt, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply { leftMargin = 8 })
        connectPanel.addView(modeRow)

        connectionModeLabel = TextView(this).apply {
            text = "MODE: ONLINE"
            setTextColor(Color.WHITE)
            textSize = 12f
            typeface = Typeface.MONOSPACE
            setPadding(0, 16, 0, 28)
        }
        connectPanel.addView(connectionModeLabel)

        val method1Label = TextView(this).apply {
            text = "METHOD 1: ENTER CAMERA ID"
            setTextColor(Color.LTGRAY)
            textSize = 12f
            typeface = Typeface.MONOSPACE
        }
        connectPanel.addView(method1Label)

        cameraIdInput = EditText(this).apply {
            hint = "123456"
            setHintTextColor(Color.DKGRAY)
            setTextColor(Color.WHITE)
            setBackgroundColor(Color.parseColor("#141414"))
            textSize = 22f
            typeface = Typeface.MONOSPACE
            gravity = Gravity.CENTER
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS
            setPadding(24, 24, 24, 24)
        }
        connectPanel.addView(cameraIdInput, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = 12; bottomMargin = 16 })

        val btnConnect = makeButton("CONNECT", filled = true) {
            val id = cameraIdInput.text.toString().trim().uppercase()
            if (id.length >= 3) {
                connectToCamera(id)
            } else {
                statusMessage.text = "ENTER A VALID CAMERA ID"
            }
        }
        connectPanel.addView(btnConnect)

        val method2Label = TextView(this).apply {
            text = "METHOD 2: SCAN QR CODE"
            setTextColor(Color.LTGRAY)
            textSize = 12f
            typeface = Typeface.MONOSPACE
            setPadding(0, 36, 0, 12)
        }
        connectPanel.addView(method2Label)

        val btnScanQr = makeButton("SCAN QR CODE", filled = false) {
            openQrScanner()
        }
        connectPanel.addView(btnScanQr)

        statusMessage = TextView(this).apply {
            text = ""
            setTextColor(Color.WHITE)
            textSize = 13f
            typeface = Typeface.MONOSPACE
            gravity = Gravity.CENTER
            setPadding(0, 32, 0, 16)
        }
        connectPanel.addView(statusMessage)

        retryButton = makeButton("RETRY", filled = false) {
            if (targetCameraId.isNotBlank()) connectToCamera(targetCameraId)
        }.apply { visibility = View.GONE }
        connectPanel.addView(retryButton)

        rootFrame.addView(connectPanel)

        // --- LIVE VIEWER PANEL ---
        livePanel = FrameLayout(this).apply {
            setBackgroundColor(Color.BLACK)
            visibility = View.GONE
        }

        videoImageView = ImageView(this).apply {
            scaleType = ImageView.ScaleType.FIT_CENTER
            setBackgroundColor(Color.BLACK)
            setOnClickListener {
                if (isFullscreen) toggleFullscreen()
            }
        }
        livePanel.addView(videoImageView, FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.MATCH_PARENT
        ))

        val topOverlay = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#AA000000"))
            setPadding(24, 32, 24, 16)
        }
        metaHeader = TextView(this).apply {
            text = "CONNECTED"
            setTextColor(Color.WHITE)
            textSize = 12f
            typeface = Typeface.MONOSPACE
        }
        locationStrip = TextView(this).apply {
            text = ""
            setTextColor(Color.LTGRAY)
            textSize = 11f
            typeface = Typeface.MONOSPACE
            visibility = View.GONE
        }
        topOverlay.addView(metaHeader)
        topOverlay.addView(locationStrip)
        livePanel.addView(topOverlay, FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.WRAP_CONTENT,
            Gravity.TOP
        ))

        // 7 exact working controls in clean compact bar
        controlsBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            setBackgroundColor(Color.parseColor("#CC000000"))
            setPadding(12, 16, 12, 24)
        }
        val ctrlSpecs = listOf(
            "PHOTO" to { takeRemotePhoto() },
            "FLIP" to { sendCommand("flip", null) },
            "ZOOM+" to { adjustZoom(+0.5f) },
            "ZOOM-" to { adjustZoom(-0.5f) },
            "FULL" to { toggleFullscreen() },
            "SAVE" to { saveCurrentFrameLocally() },
            "END" to { disconnectViewer() }
        )
        for ((label, action) in ctrlSpecs) {
            val b = Button(this).apply {
                text = label
                textSize = 10f
                setTextColor(if (label == "END") Color.WHITE else Color.BLACK)
                setBackgroundColor(if (label == "END") Color.parseColor("#333333") else Color.WHITE)
                setPadding(8, 16, 8, 16)
                setOnClickListener { action() }
            }
            controlsBar.addView(b, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                leftMargin = 4
                rightMargin = 4
            })
        }
        livePanel.addView(controlsBar, FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.WRAP_CONTENT,
            Gravity.BOTTOM
        ))
        rootFrame.addView(livePanel)

        // --- QR SCANNER PANEL ---
        qrScannerPanel = FrameLayout(this).apply {
            setBackgroundColor(Color.BLACK)
            visibility = View.GONE
        }
        qrPreviewView = PreviewView(this)
        qrScannerPanel.addView(qrPreviewView)
        val btnCloseScan = makeButton("CLOSE SCANNER", filled = true) { closeQrScanner() }
        qrScannerPanel.addView(btnCloseScan, FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.WRAP_CONTENT,
            Gravity.BOTTOM
        ))
        rootFrame.addView(qrScannerPanel)

        setContentView(rootFrame)
    }

    private fun makeSmallModeButton(label: String, onClick: () -> Unit): Button {
        return Button(this).apply {
            text = label
            textSize = 10f
            setTextColor(Color.WHITE)
            setBackgroundColor(Color.parseColor("#1B1B1B"))
            setPadding(8, 20, 8, 20)
            setOnClickListener { onClick() }
        }
    }

    private fun makeButton(label: String, filled: Boolean, onClick: () -> Unit): Button {
        return Button(this).apply {
            text = label
            setTextColor(if (filled) Color.BLACK else Color.WHITE)
            setBackgroundColor(if (filled) Color.WHITE else Color.parseColor("#1A1A1A"))
            typeface = Typeface.DEFAULT_BOLD
            setPadding(24, 24, 24, 24)
            setOnClickListener { onClick() }
        }
    }

    private fun selectConnectionType(mode: String) {
        connectionType = mode
        connectionModeLabel.text = "MODE: $mode"
        stopLocalNsdDiscovery()

        when (mode) {
            "WI-FI / HOTSPOT" -> {
                statusMessage.text = "SEARCHING LOCAL WI-FI / HOTSPOT CAMERAS..."
                startLocalNsdDiscovery()
            }
            "BLUETOOTH" -> {
                val btMgr = getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
                val enabled = btMgr?.adapter?.isEnabled == true
                statusMessage.text = if (enabled) {
                    "BLUETOOTH READY FOR PAIRING (USE WI-FI / HOTSPOT FOR FULL VIDEO)"
                } else {
                    "ENABLE BLUETOOTH IN ANDROID SETTINGS FOR OFFLINE PAIRING"
                }
            }
            else -> {
                statusMessage.text = ""
            }
        }
    }

    private fun startLocalNsdDiscovery() {
        try {
            nsdManager = getSystemService(Context.NSD_SERVICE) as NsdManager
            nsdDiscoveryListener = object : NsdManager.DiscoveryListener {
                override fun onDiscoveryStarted(regType: String) {}
                override fun onServiceFound(serviceInfo: NsdServiceInfo) {
                    val foundName = serviceInfo.serviceName
                    if (foundName.startsWith("MonoCam-")) {
                        val id = foundName.removePrefix("MonoCam-")
                        runOnUiThread {
                            cameraIdInput.setText(id)
                            statusMessage.text = "FOUND LOCAL CAMERA: $id"
                        }
                    }
                }
                override fun onServiceLost(serviceInfo: NsdServiceInfo) {}
                override fun onDiscoveryStopped(serviceType: String) {}
                override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {}
                override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {}
            }
            nsdManager?.discoverServices("_monocam._tcp.", NsdManager.PROTOCOL_DNS_SD, nsdDiscoveryListener)
        } catch (_: Exception) {
        }
    }

    private fun stopLocalNsdDiscovery() {
        try {
            nsdDiscoveryListener?.let { nsdManager?.stopServiceDiscovery(it) }
        } catch (_: Exception) {
        }
    }

    private fun openQrScanner() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            startQrScannerCamera()
        } else {
            cameraScanPermissionLauncher.launch(Manifest.permission.CAMERA)
        }
    }

    private fun startQrScannerCamera() {
        qrScannerPanel.visibility = View.VISIBLE
        val providerFuture = ProcessCameraProvider.getInstance(this)
        providerFuture.addListener({
            qrCameraProvider = providerFuture.get()
            val preview = Preview.Builder().build().apply {
                setSurfaceProvider(qrPreviewView.surfaceProvider)
            }
            val analyzer = ImageAnalysis.Builder()
                .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                .build()
            val reader = MultiFormatReader()
            analyzer.setAnalyzer(qrExecutor) { image ->
                try {
                    val buffer = image.planes[0].buffer
                    val data = ByteArray(buffer.remaining())
                    buffer.get(data)
                    val source = PlanarYUVLuminanceSource(
                        data, image.width, image.height, 0, 0, image.width, image.height, false
                    )
                    val bitmap = BinaryBitmap(HybridBinarizer(source))
                    val result = reader.decode(bitmap).text
                    val parsedId = extractCameraId(result)
                    if (parsedId != null) {
                        runOnUiThread {
                            closeQrScanner()
                            cameraIdInput.setText(parsedId)
                            connectToCamera(parsedId)
                        }
                    }
                } catch (_: Exception) {
                    // No QR frame detected yet
                } finally {
                    image.close()
                }
            }
            qrCameraProvider?.unbindAll()
            qrCameraProvider?.bindToLifecycle(this, CameraSelector.DEFAULT_BACK_CAMERA, preview, analyzer)
        }, ContextCompat.getMainExecutor(this))
    }

    private fun closeQrScanner() {
        qrCameraProvider?.unbindAll()
        qrScannerPanel.visibility = View.GONE
    }

    private fun extractCameraId(raw: String): String? {
        val trimmed = raw.trim()
        if (trimmed.contains("id=")) {
            return trimmed.substringAfter("id=").substringBefore("&").uppercase()
        }
        return if (trimmed.length in 3..24) trimmed.uppercase() else null
    }

    private fun connectToCamera(id: String) {
        targetCameraId = id
        retryButton.visibility = View.GONE
        statusMessage.text = "WAITING FOR CAMERA AUTHORIZATION"

        val wsUrl = BuildConfig.SIGNALING_WS_URL
        if (wsUrl.contains("YOUR-SERVER-HOST")) {
            statusMessage.text = "CONFIGURE SIGNALING_WS_URL FOR ONLINE CONNECTION"
            return
        }

        ws?.close(1000, "Reconnect")
        val request = Request.Builder().url(wsUrl).build()
        ws = httpClient.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                webSocket.send(JSONObject().apply {
                    put("type", "viewer:join")
                    put("roomId", targetCameraId)
                    put("viewerLabel", Build.MODEL ?: "Viewer Phone")
                }.toString())
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                val msg = JSONObject(text)
                when (msg.optString("type")) {
                    "viewer:pending" -> runOnUiThread {
                        val online = msg.optBoolean("cameraOnline", false)
                        if (online) {
                            statusMessage.text = "WAITING FOR CAMERA AUTHORIZATION"
                        } else {
                            statusMessage.text = "CAMERA OFFLINE"
                            retryButton.visibility = View.VISIBLE
                        }
                    }
                    "viewer:denied" -> runOnUiThread {
                        livePanel.visibility = View.GONE
                        connectPanel.visibility = View.VISIBLE
                        statusMessage.text = "CONNECTION REJECTED"
                        retryButton.visibility = View.VISIBLE
                    }
                    "camera:offline" -> runOnUiThread {
                        livePanel.visibility = View.GONE
                        connectPanel.visibility = View.VISIBLE
                        statusMessage.text = "CAMERA OFFLINE"
                        retryButton.visibility = View.VISIBLE
                    }
                    "viewer:authorized" -> runOnUiThread {
                        targetCameraName = msg.optString("cameraName", targetCameraId)
                        showLiveScreen(msg.optString("address", ""))
                    }
                    "room:telemetry" -> runOnUiThread {
                        targetCameraName = msg.optString("cameraName", targetCameraName)
                        updateMetaHeader(msg.optString("address", ""))
                    }
                    "relay:frame" -> {
                        val dataUrl = msg.optString("frame")
                        val base64Part = dataUrl.substringAfter(",", dataUrl)
                        val bytes = Base64.decode(base64Part, Base64.DEFAULT)
                        val bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
                        if (bmp != null) {
                            lastBitmap = bmp
                            runOnUiThread { videoImageView.setImageBitmap(bmp) }
                        }
                    }
                }
            }
        })
    }

    private fun showLiveScreen(address: String) {
        connectPanel.visibility = View.GONE
        livePanel.visibility = View.VISIBLE
        updateMetaHeader(address)
    }

    private fun updateMetaHeader(address: String) {
        metaHeader.text = "ID: $targetCameraId | $targetCameraName | CONNECTED | $connectionType"
        if (address.isNotBlank()) {
            locationStrip.text = "LOCATION: $address"
            locationStrip.visibility = View.VISIBLE
        } else {
            locationStrip.visibility = View.GONE
        }
    }

    private fun sendCommand(command: String, value: Any?) {
        val payload = JSONObject().apply {
            put("type", "viewer:command")
            put("roomId", targetCameraId)
            put("command", command)
            if (value != null) put("value", value)
        }
        ws?.send(payload.toString())
    }

    private fun takeRemotePhoto() {
        sendCommand("snapshot", null)
        saveCurrentFrameLocally()
    }

    private fun adjustZoom(delta: Float) {
        currentZoom = (currentZoom + delta).coerceIn(1.0f, 5.0f)
        sendCommand("zoom", currentZoom)
    }

    private fun toggleFullscreen() {
        isFullscreen = !isFullscreen
        controlsBar.visibility = if (isFullscreen) View.GONE else View.VISIBLE
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val controller = window.insetsController
            if (isFullscreen) {
                controller?.hide(WindowInsets.Type.statusBars() or WindowInsets.Type.navigationBars())
                controller?.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            } else {
                controller?.show(WindowInsets.Type.statusBars() or WindowInsets.Type.navigationBars())
            }
        }
    }

    private fun saveCurrentFrameLocally() {
        val bmp = lastBitmap ?: return
        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, "MonoCam_Viewer_${targetCameraId}_${System.currentTimeMillis()}.jpg")
            put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/MonoCam")
            }
        }
        val uri = contentResolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values) ?: return
        contentResolver.openOutputStream(uri)?.use { out ->
            val baos = ByteArrayOutputStream()
            bmp.compress(Bitmap.CompressFormat.JPEG, 92, baos)
            out.write(baos.toByteArray())
        }
    }

    private fun disconnectViewer() {
        ws?.send(JSONObject().apply {
            put("type", "viewer:leave")
            put("roomId", targetCameraId)
        }.toString())
        ws?.close(1000, "Viewer disconnected")
        livePanel.visibility = View.GONE
        connectPanel.visibility = View.VISIBLE
        statusMessage.text = "DISCONNECTED"
    }

    override fun onDestroy() {
        stopLocalNsdDiscovery()
        qrCameraProvider?.unbindAll()
        ws?.close(1000, "Destroyed")
        qrExecutor.shutdown()
        super.onDestroy()
    }
}
