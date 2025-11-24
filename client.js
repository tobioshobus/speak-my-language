// client.js - Frontend WebRTC client for real-time translation
// This connects to OpenAI's Realtime API via WebRTC for low-latency speech-to-text

let peerConnection = null;
let dataChannel = null;

// UI Elements
const startBtn = document.getElementById("start");
const stopBtn = document.getElementById("stop");
const langSelect = document.getElementById("lang");
const statusDiv = document.getElementById("status");
const originalText = document.getElementById("original");
const translatedText = document.getElementById("translated");

// Update status display
function setStatus(message, type = "idle") {
  statusDiv.textContent = message;
  statusDiv.className = `status ${type}`;
}

// Start the real-time translation session
async function startRealtime() {
  try {
    startBtn.disabled = true;
    setStatus("🔄 Connecting to translation service...", "active");

    // Step 1: Get ephemeral session token from our server
    const sessionResp = await fetch("/session");
    if (!sessionResp.ok) {
      throw new Error(`Failed to create session: ${sessionResp.statusText}`);
    }
    
    const session = await sessionResp.json();
    const ephemeralKey = session?.client_secret?.value || session?.value;
    
    if (!ephemeralKey) {
      throw new Error("No ephemeral key received from server");
    }

    console.log("✅ Session created, ephemeral key received");

    // Step 2: Create WebRTC peer connection
    peerConnection = new RTCPeerConnection();
    
    // FIXED: Don't play audio from OpenAI - we only want our translated TTS audio
    peerConnection.ontrack = (event) => {
      console.log("🔇 Ignoring audio track from OpenAI (we generate our own translation audio)");
      // Don't create audio element - this prevents the echo of original audio
    };

    // Step 3: Create data channel for receiving transcript events
    dataChannel = peerConnection.createDataChannel("oai-events");
    
    dataChannel.onopen = () => {
      console.log("✅ Data channel opened");
      setStatus("🎤 Listening... Speak now!", "active");
      
      // Configure session to only transcribe, not respond
      const sessionConfig = {
        type: "session.update",
        session: {
          modalities: ["text", "audio"],
          instructions: "You are a transcription service. Only transcribe what the user says. Do not respond or engage in conversation.",
          voice: "alloy",
          input_audio_format: "pcm16",
          output_audio_format: "pcm16",
          input_audio_transcription: {
            model: "whisper-1"
          },
          turn_detection: {
            type: "server_vad",
            threshold: 0.4, // More sensitive - detects speech faster
            prefix_padding_ms: 100, // Less padding for faster start
            silence_duration_ms: 200 // Shorter silence = faster trigger (was 500ms)
          }
        }
      };
      
      dataChannel.send(JSON.stringify(sessionConfig));
      console.log("📤 Sent session configuration");
    };
    
    dataChannel.onclose = () => {
      console.log("📴 Data channel closed");
      setStatus("Connection closed", "idle");
    };
    
    dataChannel.onerror = (error) => {
      console.error("❌ Data channel error:", error);
      setStatus("Data channel error", "error");
    };

    // Handle transcript messages from OpenAI
    dataChannel.onmessage = async (event) => {
      try {
        const msg = JSON.parse(event.data);
        
        // Log ALL events to see what we're getting
        console.log("📨 Event Type:", msg.type);
        
        // OpenAI Realtime API sends various event types
        // Look for input audio transcription events (what the user said)
        if (msg.type === "conversation.item.input_audio_transcription.completed") {
          const text = msg.transcript || "";
          
          if (text.trim().length === 0) {
            return; // Skip empty transcripts
          }

          console.log(`🎤 Transcript (conversation):`, text);
          originalText.textContent = text;

          // Translate immediately
          await translateAndSpeak(text);
        } 
        // Also handle input_audio_transcription.completed event
        else if (msg.type === "input_audio_transcription.completed") {
          const text = msg.transcript || "";
          
          if (text.trim().length === 0) {
            return;
          }

          console.log(`🎤 Transcript (input):`, text);
          originalText.textContent = text;

          await translateAndSpeak(text);
        }
        // Handle conversation.item.created with transcript
        else if (msg.type === "conversation.item.created" && msg.item?.content) {
          const transcriptContent = msg.item.content.find(c => c.type === "input_audio");
          if (transcriptContent?.transcript) {
            const text = transcriptContent.transcript;
            console.log(`🎤 Transcript (created):`, text);
            originalText.textContent = text;
            await translateAndSpeak(text);
          }
        }
        // Block assistant audio output
        else if (msg.type === "response.audio.delta" || msg.type === "response.audio_transcript.delta") {
          console.log("🔇 Blocking assistant audio");
          // Don't process these - we don't want the AI speaking
        }
        else if (msg.type === "response.done") {
          console.log("🔇 Ignoring assistant response completion");
        }
        else {
          // Log other events for debugging
          console.log("📋 Other event:", msg.type);
        }
      } catch (error) {
        console.error("❌ Error processing message:", error);
      }
    };

    // Step 4: Get user's microphone
    setStatus("🎤 Requesting microphone access...", "active");
    const stream = await navigator.mediaDevices.getUserMedia({ 
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      } 
    });
    
    console.log("✅ Microphone access granted");
    
    // Add microphone track to peer connection
    for (const track of stream.getTracks()) {
      peerConnection.addTrack(track, stream);
    }

    // Step 5: Create WebRTC offer
    const offer = await peerConnection.createOffer();
    await peerConnection.setLocalDescription(offer);

    console.log("📤 Sending SDP offer to OpenAI...");

    // Step 6: Send offer to OpenAI Realtime API
    const rtcResp = await fetch("https://api.openai.com/v1/realtime?model=gpt-4o-realtime-preview-2024-12-17", {
      method: "POST",
      body: offer.sdp,
      headers: {
        "Authorization": `Bearer ${ephemeralKey}`,
        "Content-Type": "application/sdp",
      },
    });

    if (!rtcResp.ok) {
      throw new Error(`Realtime API error: ${rtcResp.statusText}`);
    }

    // Step 7: Set remote description from OpenAI's answer
    const answerSDP = await rtcResp.text();
    await peerConnection.setRemoteDescription({ 
      type: "answer", 
      sdp: answerSDP 
    });

    console.log("✅ WebRTC connection established");
    setStatus("🎤 Connected! Start speaking...", "active");
    
    // Update UI
    startBtn.style.display = "none";
    stopBtn.style.display = "inline-block";

  } catch (error) {
    console.error("❌ Error starting realtime:", error);
    setStatus(`Error: ${error.message}`, "error");
    startBtn.disabled = false;
    cleanup();
  }
}

// Translate text and play audio
async function translateAndSpeak(text) {
  try {
    const startTime = performance.now();
    const targetLang = langSelect.value;
    
    console.log(`🌍 Translating to ${targetLang}...`);
    setStatus(`🌍 Translating to ${targetLang}...`, "active");

    // Call our translation endpoint
    const translateStart = performance.now();
    const translateResp = await fetch("/translate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ 
        text: text, 
        target: targetLang 
      }),
    });

    if (!translateResp.ok) {
      throw new Error("Translation failed");
    }

    const { translated } = await translateResp.json();
    const translateTime = performance.now() - translateStart;
    console.log(`✅ Translation: "${translated}" (${translateTime.toFixed(0)}ms)`);
    translatedText.textContent = translated;

    // Convert translated text to speech
    console.log("🔊 Generating speech...");
    const ttsStart = performance.now();
    const ttsResp = await fetch("/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ 
        text: translated, 
        voice: "alloy",
        format: "opus"
      }),
    });

    if (!ttsResp.ok) {
      throw new Error("TTS failed");
    }

    // Play the audio
    const arrayBuffer = await ttsResp.arrayBuffer();
    const ttsTime = performance.now() - ttsStart;
    console.log(`📦 Audio received: ${arrayBuffer.byteLength} bytes (${ttsTime.toFixed(0)}ms)`);
    
    const decodeStart = performance.now();
    const audioContext = new (window.AudioContext || window.webkitAudioContext)();
    const audioBuffer = await audioContext.decodeAudioData(arrayBuffer);
    const decodeTime = performance.now() - decodeStart;
    
    console.log(`🎵 Audio decoded: ${audioBuffer.duration.toFixed(2)}s (${decodeTime.toFixed(0)}ms)`);
    
    const source = audioContext.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(audioContext.destination);
    source.start(0);

    const totalTime = performance.now() - startTime;
    console.log(`✅ TOTAL TIME: ${totalTime.toFixed(0)}ms (Translation: ${translateTime.toFixed(0)}ms, TTS: ${ttsTime.toFixed(0)}ms, Decode: ${decodeTime.toFixed(0)}ms)`);
    console.log("🔊 Playing translated audio");
    setStatus("🎤 Listening... Speak now!", "active");

  } catch (error) {
    console.error("❌ Translation/TTS error:", error);
    setStatus("Translation error - still listening", "error");
  }
}

// Stop translation and cleanup
function stopRealtime() {
  console.log("⏹️ Stopping translation...");
  cleanup();
  setStatus("Stopped. Click Start to begin again.", "idle");
  startBtn.style.display = "inline-block";
  stopBtn.style.display = "none";
  startBtn.disabled = false;
  originalText.textContent = "Waiting for speech...";
  translatedText.textContent = "Translation will appear here...";
}

// Cleanup WebRTC resources
function cleanup() {
  if (dataChannel) {
    dataChannel.close();
    dataChannel = null;
  }
  
  if (peerConnection) {
    peerConnection.close();
    peerConnection = null;
  }
}

// Event listeners
startBtn.addEventListener("click", startRealtime);
stopBtn.addEventListener("click", stopRealtime);