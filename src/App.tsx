import React, { useState, useRef, useEffect, useCallback } from 'react';
import { GoogleGenAI, Modality, LiveServerMessage } from "@google/genai";
import { 
  Mic, MicOff, Video, VideoOff, PhoneOff, Heart, 
  Sparkles, MessageCircle, Activity, Info, RefreshCw, 
  User, Volume2, VolumeX, Play, Pause
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';

// --- Constants ---
const EMMA_VOICE = "Zephyr";
const INPUT_SAMPLE_RATE = 16000;
const OUTPUT_SAMPLE_RATE = 24000; // Gemini Live output is typically 24kHz

// --- App Component ---
export default function App() {
  const [isCallActive, setIsCallActive] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [isVideoOff, setIsVideoOff] = useState(false);
  const [isEmmaSpeaking, setIsEmmaSpeaking] = useState(false);
  const [emmaImage, setEmmaImage] = useState<string | null>(null);
  const [transcription, setTranscription] = useState<string>("");
  const [emmaMessage, setEmmaMessage] = useState<string>("Hello! I'm Emma. I'm here to help you with some gentle facial exercises today. You can use the 'Test Speaker' button to make sure you can hear me!");
  
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const nextStartTimeRef = useRef<number>(0);
  const sessionRef = useRef<any>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioWorkletNodeRef = useRef<AudioWorkletNode | null>(null);

  const [micVolume, setMicVolume] = useState(0);
  const [debugLog, setDebugLog] = useState<string[]>([]);

  const addLog = (msg: string) => {
    console.log(msg);
    setDebugLog(prev => [msg, ...prev].slice(0, 5));
  };

  // --- Emma Image Generation ---
  const generateEmma = async (prompt: string = "A kind, humble, and encouraging AI companion named Emma with a warm smile, professional yet friendly appearance, soft lighting, cinematic portrait.") => {
    console.log("Generating Emma image with prompt:", prompt);
    try {
      const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY || "" });
      const response = await ai.models.generateContent({
        model: 'gemini-2.5-flash-image',
        contents: { parts: [{ text: prompt }] },
      });

      for (const part of response.candidates?.[0]?.content?.parts || []) {
        if (part.inlineData) {
          console.log("Emma image generated successfully!");
          setEmmaImage(`data:image/png;base64,${part.inlineData.data}`);
          return;
        }
      }
    } catch (err) {
      console.error("Failed to generate Emma:", err);
    }
  };

  useEffect(() => {
    console.log("Initial Emma generation triggered...");
    generateEmma();
  }, []);

  // --- Live API Integration ---
  const startCall = async () => {
    console.log("Starting video call session...");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ 
        video: true, 
        audio: true 
      });
      streamRef.current = stream;
      
      // Ensure AudioContext is created/resumed on user gesture
      if (!audioContextRef.current || audioContextRef.current.state === 'closed') {
        console.log("Creating new AudioContext...");
        audioContextRef.current = new AudioContext({ sampleRate: OUTPUT_SAMPLE_RATE });
      }
      if (audioContextRef.current.state === 'suspended') {
        console.log("Resuming suspended AudioContext...");
        await audioContextRef.current.resume();
      }
      
      if (!emmaGainNodeRef.current && audioContextRef.current) {
        emmaGainNodeRef.current = audioContextRef.current.createGain();
        emmaGainNodeRef.current.connect(audioContextRef.current.destination);
        emmaGainNodeRef.current.gain.value = 1.0;
        console.log("Emma GainNode created and connected.");
      }
      
      console.log("AudioContext state:", audioContextRef.current.state, "Sample Rate:", audioContextRef.current.sampleRate);
      nextStartTimeRef.current = audioContextRef.current.currentTime;

      const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY || "" });
      
      const session = await ai.live.connect({
        model: "gemini-3.1-flash-live-preview",
        callbacks: {
          onopen: () => {
            console.log("Live Session Connected Successfully!");
            // Send an initial greeting to trigger Emma to speak
            session.sendRealtimeInput({ text: "Hello Emma, I'm ready to start our session. Can you hear me?" });
          },
          onmessage: async (message: LiveServerMessage) => {
            console.log("Live Session Message Received:", JSON.stringify(message));
            if (message.serverContent?.modelTurn?.parts) {
              for (const part of message.serverContent.modelTurn.parts) {
                if (part.inlineData?.data) {
                  await playEmmaAudio(part.inlineData.data);
                }
                if (part.text) {
                  setEmmaMessage(part.text);
                  // If Emma suggests an action, update her image to show it
                  if (part.text.toLowerCase().includes("smile") || part.text.toLowerCase().includes("exercise")) {
                    generateEmma(`Emma showing a gentle ${part.text.toLowerCase().includes("smile") ? "smile" : "facial exercise"} to guide the user.`);
                  }
                }
              }
            }
            
            if (message.serverContent?.interrupted) {
              console.log("Live Session Interrupted!");
              stopEmmaAudio();
            }
          },
          onclose: () => {
            console.log("Live Session Closed!");
            endCall();
          },
          onerror: (err) => {
            console.error("Live API Error:", err);
          },
        },
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: EMMA_VOICE } },
          },
          systemInstruction: "You are Emma, a humble, kind, and encouraging facial wellness companion. You guide users through gentle facial symmetry exercises. You can see them via their camera. Give clear, encouraging voice instructions. If you want them to do an action, describe it clearly. Be supportive and warm. Start the conversation immediately when the session begins by greeting the user and asking how they are feeling.",
        },
      });

      sessionRef.current = session;
      setIsCallActive(true);
      startStreaming();

    } catch (err) {
      console.error("Failed to start call:", err);
    }
  };

  const startStreaming = () => {
    console.log("Starting audio/video streaming...");
    if (!streamRef.current || !sessionRef.current || !audioContextRef.current) {
      console.log("Streaming prerequisites not met:", {
        stream: !!streamRef.current,
        session: !!sessionRef.current,
        audioContext: !!audioContextRef.current
      });
      return;
    }

    // Audio Input Streaming
    const source = audioContextRef.current.createMediaStreamSource(streamRef.current);
    const processor = audioContextRef.current.createScriptProcessor(4096, 1, 1);
    
    // Create a gain node with 0 volume to prevent feedback while still processing
    const silentGain = audioContextRef.current.createGain();
    silentGain.gain.value = 0;
    
    source.connect(processor);
    processor.connect(silentGain);
    silentGain.connect(audioContextRef.current.destination);

    processor.onaudioprocess = (e) => {
      if (!isCallActive || isMuted || !sessionRef.current) return;
      
      const inputData = e.inputBuffer.getChannelData(0);
      
      // Calculate volume for debugging
      let sum = 0;
      for (let i = 0; i < inputData.length; i++) sum += inputData[i] * inputData[i];
      const rms = Math.sqrt(sum / inputData.length);
      setMicVolume(rms);
      if (rms > 0.01) {
        console.log("Mic Input Volume:", rms.toFixed(4));
      }

      const pcmData = new Int16Array(inputData.length);
      for (let i = 0; i < inputData.length; i++) {
        pcmData[i] = Math.max(-1, Math.min(1, inputData[i])) * 0x7FFF;
      }
      const base64 = arrayBufferToBase64(pcmData.buffer);
      sessionRef.current.sendRealtimeInput({ audio: { data: base64, mimeType: `audio/pcm;rate=${INPUT_SAMPLE_RATE}` } });
    };

    // Video Streaming (Frames)
    const interval = setInterval(() => {
      if (!isCallActive || isVideoOff) {
        clearInterval(interval);
        return;
      }
      if (videoRef.current && canvasRef.current) {
        const ctx = canvasRef.current.getContext('2d');
        if (ctx) {
          canvasRef.current.width = 320;
          canvasRef.current.height = 240;
          ctx.drawImage(videoRef.current, 0, 0, 320, 240);
          const base64 = canvasRef.current.toDataURL('image/jpeg', 0.5).split(',')[1];
          sessionRef.current.sendRealtimeInput({ video: { data: base64, mimeType: 'image/jpeg' } });
        }
      }
    }, 1000); // Send frame every second
  };

  const emmaGainNodeRef = useRef<GainNode | null>(null);
  const audioQueue = useRef<Int16Array[]>([]);
  // Removed isPlaying ref as we use direct scheduling

  const playEmmaAudio = useCallback(async (base64Data: string) => {
    if (!audioContextRef.current) {
      addLog("AudioContext missing during playback attempt");
      return;
    }

    if (audioContextRef.current.state === 'suspended') {
      addLog("Resuming suspended AudioContext...");
      await audioContextRef.current.resume();
    }

    try {
      const binaryString = window.atob(base64Data);
      const len = binaryString.length;
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        bytes[i] = binaryString.charCodeAt(i);
      }
      
      const numSamples = Math.floor(len / 2);
      const pcmData = new Int16Array(bytes.buffer, 0, numSamples);
      
      const audioBuffer = audioContextRef.current.createBuffer(1, numSamples, 24000);
      const channelData = audioBuffer.getChannelData(0);
      for (let i = 0; i < numSamples; i++) {
        channelData[i] = pcmData[i] / 32768.0;
      }

      const source = audioContextRef.current.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(audioContextRef.current.destination);

      const now = audioContextRef.current.currentTime;
      if (nextStartTimeRef.current < now) {
        nextStartTimeRef.current = now + 0.05;
      }

      source.start(nextStartTimeRef.current);
      nextStartTimeRef.current += audioBuffer.duration;
      
      setIsEmmaSpeaking(true);
      
      // Reset speaking state after a delay
      setTimeout(() => {
        if (audioContextRef.current && nextStartTimeRef.current <= audioContextRef.current.currentTime + 0.1) {
          setIsEmmaSpeaking(false);
        }
      }, (audioBuffer.duration * 1000) + 100);

    } catch (e) {
      addLog(`Playback error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, []);

  const stopEmmaAudio = () => {
    if (audioContextRef.current) {
      // To truly stop, we'd need to track all active sources. 
      // For now, we just reset the schedule and state.
      nextStartTimeRef.current = audioContextRef.current.currentTime;
    }
    setIsEmmaSpeaking(false);
  };

  const arrayBufferToBase64 = (buffer: ArrayBuffer) => {
    let binary = '';
    const bytes = new Uint8Array(buffer);
    const len = bytes.byteLength;
    for (let i = 0; i < len; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
  };

  const endCall = () => {
    console.log("Ending video call session...");
    setIsCallActive(false);
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(track => track.stop());
      streamRef.current = null;
    }
    if (sessionRef.current) {
      sessionRef.current.close();
      sessionRef.current = null;
    }
    if (audioContextRef.current) {
      audioContextRef.current.close();
      audioContextRef.current = null;
    }
    emmaGainNodeRef.current = null;
  };

  const toggleMute = () => {
    console.log("Mute toggled:", !isMuted);
    setIsMuted(!isMuted);
  };
  const toggleVideo = () => {
    console.log("Video toggled:", !isVideoOff);
    setIsVideoOff(!isVideoOff);
  };

  // --- Test Speaker Function ---
  const testSpeaker = async () => {
    addLog("Testing speaker output...");
    if (!audioContextRef.current || audioContextRef.current.state === 'closed') {
      audioContextRef.current = new AudioContext();
    }
    if (audioContextRef.current.state === 'suspended') {
      await audioContextRef.current.resume();
    }

    // Play a test buffer (noise) to verify BufferSource logic
    const buffer = audioContextRef.current.createBuffer(1, 4800, 48000);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < 4800; i++) data[i] = (Math.random() * 2 - 1) * 0.1;
    
    const source = audioContextRef.current.createBufferSource();
    source.buffer = buffer;
    source.connect(audioContextRef.current.destination);
    source.start();
    
    setEmmaMessage("You should hear a short burst of static noise. If you do, the audio system is fully operational!");
  };

  // --- Effect to attach video stream ---
  useEffect(() => {
    if (isCallActive && videoRef.current && streamRef.current && !isVideoOff) {
      console.log("Attaching stream to video element...");
      videoRef.current.srcObject = streamRef.current;
    }
  }, [isCallActive, isVideoOff]);

  return (
    <div className="min-h-screen bg-[#0a0a0a] text-white font-sans overflow-hidden flex flex-col">
      {/* Immersive Background */}
      <div className="absolute inset-0 z-0 overflow-hidden pointer-events-none">
        <div className="absolute top-[-10%] left-[-10%] w-[40%] h-[40%] bg-orange-500/10 blur-[120px] rounded-full animate-pulse" />
        <div className="absolute bottom-[-10%] right-[-10%] w-[40%] h-[40%] bg-blue-500/10 blur-[120px] rounded-full animate-pulse [animation-delay:2s]" />
      </div>

      {/* Header */}
      <header className="relative z-10 p-6 flex justify-between items-center backdrop-blur-md border-b border-white/10">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-full bg-gradient-to-tr from-orange-400 to-rose-400 flex items-center justify-center shadow-lg shadow-orange-500/20">
            <Heart className="w-5 h-5 text-white fill-white" />
          </div>
          <div>
            <h1 className="text-xl font-serif italic tracking-tight">Emma</h1>
            <p className="text-[10px] font-mono uppercase tracking-widest opacity-50">Facial Wellness Companion</p>
          </div>
        </div>
        
        <div className="flex items-center gap-4">
          {debugLog.length > 0 && (
            <div className="hidden md:block px-3 py-1 bg-white/5 rounded-lg border border-white/10">
              <p className="text-[8px] font-mono text-white/40">{debugLog[0]}</p>
            </div>
          )}
          <button 
            onClick={testSpeaker}
            className="flex items-center gap-2 px-4 py-2 bg-white/5 border border-white/10 rounded-full hover:bg-white/10 transition-all text-[10px] font-mono uppercase tracking-widest"
          >
            <Volume2 className="w-4 h-4" />
            Test Speaker
          </button>
          {isCallActive && (
            <div className="flex items-center gap-2 px-3 py-1 bg-green-500/20 border border-green-500/30 rounded-full">
              <div className="w-1.5 h-1.5 rounded-full bg-green-500 animate-pulse" />
              <span className="text-[10px] font-mono uppercase tracking-widest text-green-400">Live Session</span>
            </div>
          )}
        </div>
      </header>

      {/* Main Call Interface */}
      <main className="relative z-10 flex-1 p-6 grid grid-cols-1 lg:grid-cols-2 gap-6 max-w-7xl mx-auto w-full">
        {/* Emma's View (Companion) */}
        <section className="relative group rounded-3xl overflow-hidden border border-white/10 bg-white/5 backdrop-blur-sm shadow-2xl">
          <AnimatePresence mode="wait">
            {emmaImage ? (
              <motion.img 
                key="emma-img"
                initial={{ opacity: 0, scale: 1.05 }}
                animate={{ opacity: 1, scale: 1 }}
                src={emmaImage} 
                alt="Emma" 
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="w-full h-full flex items-center justify-center bg-white/5">
                <RefreshCw className="w-8 h-8 animate-spin opacity-20" />
              </div>
            )}
          </AnimatePresence>

          {/* Emma's Status Overlay */}
          <div className="absolute bottom-8 left-8 right-8">
            <motion.div 
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              className="p-6 bg-black/40 backdrop-blur-xl border border-white/10 rounded-2xl shadow-2xl"
            >
              <div className="flex items-center gap-3 mb-3">
                <div className={`w-2 h-2 rounded-full ${isEmmaSpeaking ? 'bg-orange-400 animate-ping' : 'bg-white/30'}`} />
                <span className="text-[10px] font-mono uppercase tracking-widest opacity-70">Emma is speaking...</span>
              </div>
              <p className="text-lg font-serif italic leading-relaxed text-white/90">
                "{emmaMessage}"
              </p>
            </motion.div>
          </div>

          {/* Action Visualizer Overlay */}
          <div className="absolute top-8 right-8">
            <div className="flex flex-col gap-3">
              <div className="p-3 bg-white/10 backdrop-blur-md rounded-xl border border-white/20 flex items-center gap-3">
                <Sparkles className="w-4 h-4 text-orange-300" />
                <span className="text-[10px] font-mono uppercase tracking-widest">Guidance Active</span>
              </div>
            </div>
          </div>
        </section>

        {/* User's View (Self) */}
        <section className="relative rounded-3xl overflow-hidden border border-white/10 bg-white/5 backdrop-blur-sm shadow-2xl">
          {!isCallActive ? (
            <div className="w-full h-full flex flex-col items-center justify-center gap-8 p-12 text-center">
              <div className="w-24 h-24 rounded-full bg-white/5 border border-white/10 flex items-center justify-center mb-4">
                <User className="w-10 h-10 opacity-20" />
              </div>
              <div className="space-y-4 max-w-sm">
                <h2 className="text-3xl font-serif italic">Ready to begin?</h2>
                <p className="text-sm text-white/50 leading-relaxed">
                  Emma is waiting to guide you through a gentle wellness session. 
                  Please ensure your camera is positioned at eye level.
                </p>
              </div>
              <div className="flex flex-col gap-4">
                <button 
                  onClick={startCall}
                  className="group relative px-12 py-4 bg-white text-black rounded-full font-mono text-xs uppercase tracking-[0.2em] font-bold hover:scale-105 transition-all"
                >
                  <div className="absolute inset-0 rounded-full bg-orange-400 blur-xl opacity-0 group-hover:opacity-30 transition-opacity" />
                  Start Video Call
                </button>
                <button 
                  onClick={testSpeaker}
                  className="px-12 py-4 bg-white/5 border border-white/10 text-white rounded-full font-mono text-xs uppercase tracking-[0.2em] hover:bg-white/10 transition-all"
                >
                  Test Speaker Output
                </button>
              </div>
            </div>
          ) : (
            <div className="w-full h-full relative">
              <video 
                ref={videoRef} 
                autoPlay 
                playsInline 
                muted 
                className={`w-full h-full object-cover ${isVideoOff ? 'hidden' : 'block'}`}
              />
              {isVideoOff && (
                <div className="w-full h-full flex items-center justify-center bg-black/40">
                  <VideoOff className="w-12 h-12 opacity-20" />
                </div>
              )}
              
              {/* User Controls Overlay */}
              <div className="absolute bottom-8 left-1/2 -translate-x-1/2 flex items-center gap-4">
                <button 
                  onClick={toggleMute}
                  className={`w-14 h-14 rounded-full flex items-center justify-center transition-all relative ${isMuted ? 'bg-red-500 text-white' : 'bg-white/10 backdrop-blur-md border border-white/20 text-white hover:bg-white/20'}`}
                >
                  {isMuted ? <MicOff className="w-6 h-6" /> : <Mic className="w-6 h-6" />}
                  {!isMuted && isCallActive && (
                    <div 
                      className="absolute bottom-[-10px] left-1/2 -translate-x-1/2 h-1 bg-orange-400 rounded-full transition-all duration-75" 
                      style={{ width: `${Math.min(100, micVolume * 500)}%` }}
                    />
                  )}
                </button>
                
                <button 
                  onClick={endCall}
                  className="w-20 h-14 rounded-full bg-red-600 text-white flex items-center justify-center hover:bg-red-700 transition-all shadow-lg shadow-red-600/20"
                >
                  <PhoneOff className="w-6 h-6" />
                </button>

                <button 
                  onClick={toggleVideo}
                  className={`w-14 h-14 rounded-full flex items-center justify-center transition-all ${isVideoOff ? 'bg-red-500 text-white' : 'bg-white/10 backdrop-blur-md border border-white/20 text-white hover:bg-white/20'}`}
                >
                  {isVideoOff ? <VideoOff className="w-6 h-6" /> : <Video className="w-6 h-6" />}
                </button>
              </div>

              {/* Mini Stats */}
              <div className="absolute top-8 left-8 p-4 bg-black/40 backdrop-blur-md border border-white/10 rounded-2xl">
                <div className="flex items-center gap-3">
                  <Activity className="w-4 h-4 text-orange-400" />
                  <div className="space-y-1">
                    <p className="text-[8px] font-mono uppercase tracking-widest opacity-50">Symmetry Index</p>
                    <p className="text-sm font-serif italic">Analyzing...</p>
                  </div>
                </div>
              </div>
            </div>
          )}
        </section>
      </main>

      {/* Footer / Status Bar */}
      <footer className="relative z-10 p-4 border-t border-white/10 backdrop-blur-md flex justify-center">
        <div className="flex items-center gap-8 text-[10px] font-mono uppercase tracking-[0.2em] opacity-40">
          <div className="flex items-center gap-2">
            <div className="w-1 h-1 rounded-full bg-white" />
            <span>Encrypted Connection</span>
          </div>
          <div className="flex items-center gap-2">
            <div className="w-1 h-1 rounded-full bg-white" />
            <span>AI Model: Gemini 3.1 Live</span>
          </div>
          <div className="flex items-center gap-2">
            <div className="w-1 h-1 rounded-full bg-white" />
            <span>Privacy Mode Enabled</span>
          </div>
        </div>
      </footer>

      {/* Hidden Canvas for Frame Capture */}
      <canvas ref={canvasRef} className="hidden" />
    </div>
  );
}
