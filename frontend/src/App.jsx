import { useState, useRef, useCallback, useEffect } from "react";
import "./App.css";
import { AccessibilityProvider, useAccessibility } from "./context/AccessibilityContext";
import Navbar from "./components/Navbar";
import Sidebar from "./components/Sidebar";
import LandingPage from "./components/LandingPage";
import DocumentUpload from "./components/DocumentUpload";
import DocumentWorkspace from "./components/DocumentWorkspace";
import VoiceMode from "./components/VoiceMode";
import AccessibilityPanel from "./components/AccessibilityPanel";
import MyDocuments from "./components/MyDocuments";

const API =
  import.meta.env.VITE_API_URL ??
  (import.meta.env.DEV ? "http://127.0.0.1:8000" : "");

/* ── Toast Helper ── */
function useToast() {
  const [toast, setToast] = useState({ msg: "", type: "info", show: false });
  const timerRef = useRef(null);

  const showToast = useCallback((msg, type = "info") => {
    clearTimeout(timerRef.current);
    setToast({ msg, type, show: true });
    timerRef.current = setTimeout(
      () => setToast((t) => ({ ...t, show: false })),
      3500,
    );
  }, []);

  return { toast, showToast };
}

function cleanSpeechText(text) {
  return text
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/\*(.+?)\*/g, "$1")
    .replace(/^#+\s*/gm, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^[*-]\s+/gm, "")
    .replace(/\(Note:.*?\)\.?/gs, "")
    .replace(/\s+/g, " ")
    .trim();
}

function splitSpeechText(text, maxLength = 220) {
  const sentences = text.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [text];
  const chunks = [];
  let current = "";

  for (const sentence of sentences) {
    const trimmed = sentence.trim();
    if (!trimmed) continue;

    if (trimmed.length > maxLength) {
      if (current) chunks.push(current);
      let fragment = "";
      for (const word of trimmed.split(/\s+/)) {
        if (fragment && fragment.length + word.length + 1 > maxLength) {
          chunks.push(fragment);
          fragment = "";
        }
        fragment = fragment ? `${fragment} ${word}` : word;
      }
      current = fragment;
    } else if (current && current.length + trimmed.length + 1 > maxLength) {
      chunks.push(current);
      current = trimmed;
    } else {
      current = current ? `${current} ${trimmed}` : trimmed;
    }
  }

  if (current) chunks.push(current);
  return chunks;
}

function MainApp() {
  // Navigation views: 'landing' | 'workspace' | 'upload' | 'voice' | 'documents' | 'accessibility'
  const [currentView, setCurrentView] = useState("landing");

  // Document state
  const [docFile, setDocFile] = useState(null);
  const [docInfo, setDocInfo] = useState(null);
  const [processing, setProcessing] = useState(false);
  const [processingStep, setProcessingStep] = useState("");

  // Chat state
  const [chatHistory, setChatHistory] = useState([]);
  const [inputQuestion, setInputQuestion] = useState("");
  const [asking, setAsking] = useState(false);
  const [lastAnswer, setLastAnswer] = useState("");

  // Speech & Audio state
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [autoSpeak] = useState(true);
  const [selectedVoice, setSelectedVoice] = useState("en-IN-NeerjaNeural");
  const [readingSpeed, setReadingSpeed] = useState("Normal");

  const recognitionRef = useRef(null);
  const audioPlayerRef = useRef(null);
  const audioUrlRef = useRef(null);
  const transcriptRef = useRef("");
  const handsFreeRef = useRef(false);
  const speechGenerationRef = useRef(0);
  const askQuestionRef = useRef(null);
  const { toast, showToast } = useToast();
  const { voiceAssistance } = useAccessibility();

  /* ── Stop Speech Playback ── */
  const stopSpeaking = useCallback(() => {
    speechGenerationRef.current += 1;
    if (audioPlayerRef.current) {
      audioPlayerRef.current.pause();
      audioPlayerRef.current.currentTime = 0;
      audioPlayerRef.current = null;
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    if (window.speechSynthesis) {
      window.speechSynthesis.cancel();
    }
    setSpeaking(false);
  }, []);

  const resumeListening = useCallback(() => {
    if (!handsFreeRef.current || currentView !== "voice") return;

    window.setTimeout(() => {
      if (!handsFreeRef.current || currentView !== "voice") return;
      try {
        recognitionRef.current?.start();
        setListening(true);
      } catch (err) {
        handsFreeRef.current = false;
        setListening(false);
        showToast(`Could not restart the microphone: ${err.message}`, "error");
      }
    }, 300);
  }, [currentView, showToast]);

  const finishSpeech = useCallback(
    (generation) => {
      if (generation !== speechGenerationRef.current) return;
      setSpeaking(false);
      resumeListening();
    },
    [resumeListening],
  );

  /* ── Immediate local speech with neural TTS fallback ── */
  const speakText = useCallback(
    async (text) => {
      if (!text || !voiceAssistance) return;

      stopSpeaking();
      setSpeaking(true);
      const generation = speechGenerationRef.current;
      const speechRate = {
        "0.75x": 0.75,
        Normal: 1,
        "1.25x": 1.25,
        "1.5x": 1.5,
      }[readingSpeed] || 1;
      const cleanText = cleanSpeechText(text);

      try {
        if (window.speechSynthesis && window.SpeechSynthesisUtterance) {
          const synth = window.speechSynthesis;
          const requestedLanguage = selectedVoice.startsWith("en-IN") ? "en-IN" : "en-US";
          const voices = synth.getVoices();
          const preferredName = selectedVoice
            .replace(/^en-(IN|US)-/, "")
            .replace(/Neural$/, "")
            .toLowerCase();
          const voice =
            voices.find((item) => item.name.toLowerCase().includes(preferredName)) ||
            voices.find((item) => item.lang.toLowerCase().startsWith(requestedLanguage.toLowerCase())) ||
            voices.find((item) => item.lang.toLowerCase().startsWith("en"));
          const chunks = splitSpeechText(cleanText);

          if (!chunks.length) {
            finishSpeech(generation);
            return;
          }

          chunks.forEach((chunk, index) => {
            const utterance = new SpeechSynthesisUtterance(chunk);
            utterance.lang = requestedLanguage;
            utterance.rate = speechRate;
            if (voice) utterance.voice = voice;
            utterance.onstart = () => {
              if (generation === speechGenerationRef.current) setSpeaking(true);
            };
            utterance.onend = () => {
              if (index === chunks.length - 1) finishSpeech(generation);
            };
            utterance.onerror = (event) => {
              if (generation !== speechGenerationRef.current || event.error === "interrupted") return;
              handsFreeRef.current = false;
              setSpeaking(false);
              showToast("Speech playback failed. Please try playing the answer again.", "error");
            };
            synth.speak(utterance);
          });
          return;
        }

        const res = await fetch(`${API}/speak`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text: cleanText,
            voice: selectedVoice,
            rate: `${Math.round((speechRate - 1) * 100)}%`,
          }),
        });

        if (!res.ok) {
          throw new Error("Neural TTS service unavailable");
        }

        const blob = await res.blob();
        if (generation !== speechGenerationRef.current) return;
        const audioUrl = URL.createObjectURL(blob);
        audioUrlRef.current = audioUrl;
        const audio = new Audio(audioUrl);
        audioPlayerRef.current = audio;

        audio.onended = () => {
          audioPlayerRef.current = null;
          audioUrlRef.current = null;
          URL.revokeObjectURL(audioUrl);
          finishSpeech(generation);
        };

        audio.onerror = () => {
          audioPlayerRef.current = null;
          audioUrlRef.current = null;
          URL.revokeObjectURL(audioUrl);
          if (generation === speechGenerationRef.current) {
            handsFreeRef.current = false;
            setSpeaking(false);
            showToast("Speech playback failed. Please try playing the answer again.", "error");
          }
        };

        await audio.play();
      } catch (err) {
        if (generation === speechGenerationRef.current) {
          console.error("Speech synthesis failed:", err);
          handsFreeRef.current = false;
          setSpeaking(false);
          showToast("Could not generate speech for this answer.", "error");
        }
      }
    },
    [finishSpeech, readingSpeed, selectedVoice, showToast, stopSpeaking, voiceAssistance],
  );

  /* ── Speech Recognition (Web Speech API) ── */
  useEffect(() => {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) return;

    const recog = new SpeechRec();
    recog.continuous = false;
    recog.interimResults = true;
    recog.lang = "en-IN";

    recog.onresult = (e) => {
      const transcript = Array.from(e.results)
        .map((r) => r[0].transcript.trim())
        .filter(Boolean)
        .join(" ");
      transcriptRef.current = transcript;
      setInputQuestion(transcript);
    };

    recog.onend = () => {
      setListening(false);
      const transcript = transcriptRef.current.trim();
      transcriptRef.current = "";
      if (transcript) askQuestionRef.current?.(transcript);
    };

    recog.onerror = (e) => {
      setListening(false);
      handsFreeRef.current = false;
      if (e.error !== "no-speech") {
        showToast(`Microphone error: ${e.error}`, "error");
      }
    };

    recognitionRef.current = recog;
    return () => {
      handsFreeRef.current = false;
      recog.abort();
    };
  }, [showToast]);

  const toggleListening = useCallback(() => {
    if (!recognitionRef.current) {
      showToast("Speech recognition is not supported in this browser. Please use Chrome or Edge.", "error");
      return;
    }
    if (asking) {
      handsFreeRef.current = false;
      showToast("Follow-up listening paused. The current answer will finish.", "info");
      return;
    }
    if (listening) {
      handsFreeRef.current = false;
      recognitionRef.current.stop();
    } else if (speaking) {
      handsFreeRef.current = false;
      stopSpeaking();
    } else {
      if (!docInfo) {
        showToast("Load a document before asking a voice question.", "error");
        setCurrentView("upload");
        return;
      }
      stopSpeaking();
      setInputQuestion("");
      transcriptRef.current = "";
      handsFreeRef.current = currentView === "voice";
      try {
        recognitionRef.current.start();
        setListening(true);
      } catch (err) {
        handsFreeRef.current = false;
        setListening(false);
        showToast(`Could not start the microphone: ${err.message}`, "error");
      }
    }
  }, [asking, currentView, docInfo, listening, setCurrentView, speaking, stopSpeaking, showToast]);

  /* ── Global Accessibility Keyboard Shortcuts ── */
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.altKey && e.key.toLowerCase() === "m") {
        e.preventDefault();
        toggleListening();
      } else if (e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        stopSpeaking();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [toggleListening, stopSpeaking]);

  /* ── Process Document Pipeline ── */
  const processDocument = async (overrideFile = null) => {
    const fileToProcess = overrideFile || docFile;
    if (!fileToProcess) {
      showToast("Please choose or drag a document first.", "error");
      return;
    }

    setProcessing(true);
    setDocInfo(null);
    setChatHistory([]);
    setProcessingStep("Uploading file to ingestion server...");

    try {
      const fd = new FormData();
      fd.append("file", fileToProcess);

      setProcessingStep("Extracting text & running RapidOCR...");
      const res = await fetch(`${API}/process-document`, {
        method: "POST",
        body: fd,
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.detail || "Document processing failed");
      }

      const data = await res.json();
      setDocInfo(data);
      setCurrentView("workspace");
      showToast(`Indexed ${data.total_clauses} legal clauses into FAISS vector store.`, "success");

      // Initial greeting in chat
      if (data.summary) {
        const greeting = `I have analyzed **${data.filename}**. It is identified as a **${data.summary.document_type || "Legal Document"}** with ${data.total_clauses} indexed clauses. You can ask any question about conditions, termination rules, or obligations by text or voice!`;
        setChatHistory([
          {
            sender: "assistant",
            text: greeting,
            is_grounded: true,
            evidence: [],
          },
        ]);
        setLastAnswer(greeting);
        if (autoSpeak) {
          speakText(greeting);
        }
      }
    } catch (e) {
      showToast(e.message, "error");
    } finally {
      setProcessing(false);
      setProcessingStep("");
    }
  };

  /* ── 1-Click Sample Document Selector ── */
  const handleSampleSelect = async (filename) => {
    showToast(`Loading sample: ${filename}...`, "info");
    setProcessing(true);
    setProcessingStep(`Fetching sample ${filename}...`);

    try {
      const response = await fetch(`/samples/${filename}`);
      if (!response.ok) throw new Error("Could not load sample file from server");
      const blob = await response.blob();
      const file = new File([blob], filename, { type: blob.type });
      setDocFile(file);
      await processDocument(file);
    } catch (err) {
      showToast(`Error loading sample: ${err.message}`, "error");
      setProcessing(false);
      setProcessingStep("");
    }
  };

  /* ── Ask Question (RAG Pipeline) ── */
  const askQuestion = async (customQuery = null) => {
    const q = (customQuery || inputQuestion).trim();
    if (!q) {
      showToast("Please enter or speak a question.", "error");
      return;
    }
    if (!docInfo) {
      showToast("Please upload a document first.", "error");
      setCurrentView("upload");
      return;
    }

    // Append user question
    setChatHistory((prev) => [...prev, { sender: "user", text: q }]);
    setInputQuestion("");
    setAsking(true);
    stopSpeaking();

    try {
      const res = await fetch(`${API}/ask-question`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: q, top_k: 5 }),
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.detail || "Query failed");
      }

      const data = await res.json();
      setChatHistory((prev) => [
        ...prev,
        {
          sender: "assistant",
          text: data.answer,
          is_grounded: data.is_grounded,
          evidence: data.evidence || [],
        },
      ]);
      setLastAnswer(data.answer);

      if (autoSpeak && data.answer) {
        speakText(data.answer);
      }
    } catch (e) {
      showToast(e.message, "error");
      setChatHistory((prev) => [
        ...prev,
        {
          sender: "assistant",
          text: `An error occurred: ${e.message}`,
          is_grounded: false,
          evidence: [],
        },
      ]);
      resumeListening();
    } finally {
      setAsking(false);
    }
  };
  askQuestionRef.current = askQuestion;

  const handleNewChat = () => {
    setChatHistory([]);
    setInputQuestion("");
    setLastAnswer("");
    setCurrentView("upload");
  };

  const showSidebar = ["workspace", "upload", "voice", "documents", "accessibility"].includes(
    currentView,
  );

  return (
    <div className="app-shell">
      {/* Skip to Main Content Link for Screen Readers */}
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      {/* Top Navbar */}
      <Navbar
        currentView={currentView}
        setCurrentView={setCurrentView}
        speaking={speaking}
        stopSpeaking={stopSpeaking}
      />

      <div className="app-main-layout">
        {/* Left Sidebar (Only in app view modes) */}
        {showSidebar && (
          <Sidebar
            currentView={currentView}
            setCurrentView={setCurrentView}
            docInfo={docInfo}
            onNewChat={handleNewChat}
          />
        )}

        {/* Content Area */}
        <div id="main-content" className="app-content-area" role="main">
          {/* VIEW 1: LANDING PAGE */}
          {currentView === "landing" && (
            <LandingPage
              onUploadClick={() => setCurrentView("upload")}
              onVoiceClick={() => setCurrentView("voice")}
              onSampleClick={handleSampleSelect}
            />
          )}

          {/* VIEW 2: DOCUMENT UPLOAD */}
          {currentView === "upload" && (
            <DocumentUpload
              docFile={docFile}
              setDocFile={setDocFile}
              onProcess={() => processDocument()}
              processing={processing}
              processingStep={processingStep}
              onSampleSelect={handleSampleSelect}
            />
          )}

          {/* VIEW 3: THREE-PANEL DOCUMENT WORKSPACE */}
          {currentView === "workspace" && (
            docInfo ? (
              <DocumentWorkspace
                docInfo={docInfo}
                chatHistory={chatHistory}
                onAskQuestion={askQuestion}
                asking={asking}
                inputQuestion={inputQuestion}
                setInputQuestion={setInputQuestion}
                listening={listening}
                onToggleListening={toggleListening}
                onSpeakText={speakText}
                onSummarizeClick={() => askQuestion("Summarize the main provisions and key terms of this document.")}
              />
            ) : (
              <DocumentUpload
                docFile={docFile}
                setDocFile={setDocFile}
                onProcess={() => processDocument()}
                processing={processing}
                processingStep={processingStep}
                onSampleSelect={handleSampleSelect}
              />
            )
          )}

          {/* VIEW 4: DEDICATED VOICE MODE */}
          {currentView === "voice" && (
            <VoiceMode
              docInfo={docInfo}
              listening={listening}
              onToggleListening={toggleListening}
              speaking={speaking}
              onStopSpeaking={stopSpeaking}
              onSpeakText={speakText}
              lastAnswer={lastAnswer}
              inputQuestion={inputQuestion}
              setInputQuestion={setInputQuestion}
              onAskQuestion={askQuestion}
              asking={asking}
              selectedVoice={selectedVoice}
              setSelectedVoice={setSelectedVoice}
              readingSpeed={readingSpeed}
              setReadingSpeed={setReadingSpeed}
            />
          )}

          {/* VIEW 5: ACCESSIBILITY SETTINGS */}
          {currentView === "accessibility" && <AccessibilityPanel />}

          {/* VIEW 6: MY DOCUMENTS */}
          {currentView === "documents" && (
            <MyDocuments
              activeDoc={docInfo}
              onOpenDoc={() => setCurrentView("workspace")}
              onUploadNew={() => setCurrentView("upload")}
              onSampleSelect={handleSampleSelect}
            />
          )}
        </div>
      </div>

      {/* Accessible Toast Notification */}
      {toast.show && (
        <div
          className={`toast-notice ${toast.type}`}
          role="status"
          aria-live="polite"
        >
          <span>{toast.msg}</span>
        </div>
      )}
    </div>
  );
}

export default function App() {
  return (
    <AccessibilityProvider>
      <MainApp />
    </AccessibilityProvider>
  );
}
