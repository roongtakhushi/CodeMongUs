import { useRef, useEffect, useState, useCallback } from 'react';
import { motion } from 'framer-motion';
import Editor from '@monaco-editor/react';
import useGameStore from '../../store/gameStore';
import { useYjs } from '../../hooks/useYjs';

/**
 * Custom Y.Text ↔ Monaco binding (replaces y-monaco to avoid Vite import issues).
 * Listens for Y.Text observe events → applies edits to Monaco model,
 * and Monaco onDidChangeModelContent → applies edits to Y.Text.
 */
function bindYTextToMonaco(yText, yDoc, editor) {
  // Mutex flag: prevents echo loops where a remote change triggers a local
  // change event that would be sent back over the network.
  let isMutexLocked = false;
  const model = editor.getModel();
  if (!model) return { destroy: () => { } };

  // Sync initial content from Y.Text → Monaco
  const initialContent = yText.toString();
  if (model.getValue() !== initialContent) {
    isMutexLocked = true;
    model.setValue(initialContent);
    isMutexLocked = false;
  }

  // ─── Y.Text → Monaco (remote edits arrive here) ───
  // Follows the OFFICIAL y-monaco binding approach:
  //   • Apply each delta operation ONE AT A TIME with model.applyEdits()
  //   • This is critical because Yjs deltas assume SEQUENTIAL application —
  //     each edit mutates the model before the next position is calculated.
  //   • Index tracking: advance for retain & insert, NOT for delete.
  const yObserver = (event) => {
    if (isMutexLocked) return;
    isMutexLocked = true;

    let index = 0;
    for (const op of event.delta) {
      if (op.retain !== undefined) {
        index += op.retain;
      } else if (op.insert !== undefined) {
        const pos = model.getPositionAt(index);
        const text = typeof op.insert === 'string' ? op.insert : String(op.insert);
        model.applyEdits([{
          range: {
            startLineNumber: pos.lineNumber,
            startColumn: pos.column,
            endLineNumber: pos.lineNumber,
            endColumn: pos.column,
          },
          text,
        }]);
        // Advance index past the inserted text (model has already grown)
        index += text.length;
      } else if (op.delete !== undefined) {
        const startPos = model.getPositionAt(index);
        const endPos = model.getPositionAt(index + op.delete);
        model.applyEdits([{
          range: {
            startLineNumber: startPos.lineNumber,
            startColumn: startPos.column,
            endLineNumber: endPos.lineNumber,
            endColumn: endPos.column,
          },
          text: '',
        }]);
        // Do NOT advance index — deleted chars are gone, next char is now at `index`
      }
    }

    isMutexLocked = false;
  };

  yText.observe(yObserver);

  // ─── Monaco → Y.Text (local edits sent to peers) ───
  const monacoDisposable = model.onDidChangeContent((event) => {
    if (isMutexLocked) return;
    isMutexLocked = true;

    yDoc.transact(() => {
      // Process changes in reverse offset order so indices don't shift
      event.changes
        .sort((a, b) => b.rangeOffset - a.rangeOffset)
        .forEach((change) => {
          yText.delete(change.rangeOffset, change.rangeLength);
          yText.insert(change.rangeOffset, change.text);
        });
    });

    isMutexLocked = false;
  });

  return {
    destroy: () => {
      yText.unobserve(yObserver);
      monacoDisposable.dispose();
    },
  };
}

// Track which game sessions have already had starter code injected.
// Module-level so it survives React strict-mode remounts.
const injectedSessions = new Set();

export default function CodeEditor() {
  const { activeSabotage, prompt, players, roomCode, profile, user, gameSettings, setEditorCode, hostUid, gameStartTime } = useGameStore();
  const displayName = profile?.displayName || user?.name || 'Player';

  // Determine if this player is a ghost (eliminated or left)
  const myStatus = players?.find(p => p.uid === user?.uid)?.status;
  const amGhost = myStatus && myStatus !== 'alive';
  const { yDoc, yText, isConnected, awareness, awarenessVersion, broadcastAwareness } = useYjs(roomCode, displayName);
  // Language is locked to host's selection from game settings
  const lang = gameSettings?.language || 'javascript';
  const monacoLang = lang === 'cpp' ? 'cpp' : lang;
  const editorRef = useRef(null);
  const monacoRef = useRef(null);
  const bindingRef = useRef(null);
  const decorationsRef = useRef([]);
  const [editorReady, setEditorReady] = useState(false);
  const [remoteUsers, setRemoteUsers] = useState([]);

  // Listen for awareness changes and update remote cursor decorations
  useEffect(() => {
    if (!awareness) return;

    const onAwarenessChange = () => {
      const users = [];
      awareness.states.forEach((state, clientId) => {
        if (state && state.name) {
          users.push({ ...state, clientId });
        }
      });
      setRemoteUsers(users);
    };

    awareness.listeners.add(onAwarenessChange);
    // Also run immediately to pick up any existing states
    onAwarenessChange();
    return () => {
      awareness.listeners.delete(onAwarenessChange);
    };
  }, [awareness, awarenessVersion]);

  // Track local cursor position and broadcast via awareness
  useEffect(() => {
    if (!editorRef.current || !awareness) return;

    const editor = editorRef.current;
    const disposable = editor.onDidChangeCursorPosition((e) => {
      if (awareness.localState) {
        awareness.localState.cursor = {
          lineNumber: e.position.lineNumber,
          column: e.position.column,
        };
        broadcastAwareness();
      }
    });

    const selDisposable = editor.onDidChangeCursorSelection((e) => {
      if (awareness.localState) {
        awareness.localState.selection = {
          startLineNumber: e.selection.startLineNumber,
          startColumn: e.selection.startColumn,
          endLineNumber: e.selection.endLineNumber,
          endColumn: e.selection.endColumn,
        };
        broadcastAwareness();
      }
    });

    // Also broadcast cursor on every content change (typing)
    const contentDisposable = editor.onDidChangeModelContent(() => {
      broadcastAwareness();
    });

    return () => {
      disposable.dispose();
      selDisposable.dispose();
      contentDisposable.dispose();
    };
  }, [editorReady, awareness, broadcastAwareness]);

  // Render remote cursor decorations in Monaco
  useEffect(() => {
    if (!editorRef.current || !monacoRef.current) return;

    const editor = editorRef.current;
    const monaco = monacoRef.current;
    const newDecorations = [];

    remoteUsers.forEach((u) => {
      if (!u.cursor) return;

      const { lineNumber, column } = u.cursor;
      const safeId = 'u' + (u.clientId?.replace(/[^a-zA-Z0-9]/g, '') || 'x');

      // Cursor line decoration
      newDecorations.push({
        range: new monaco.Range(lineNumber, column, lineNumber, column + 1),
        options: {
          className: `yjs-cursor-${safeId}`,
          stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
        },
      });

      // Whole-line highlight
      newDecorations.push({
        range: new monaco.Range(lineNumber, 1, lineNumber, 1),
        options: {
          isWholeLine: true,
          className: `yjs-cursor-line-${safeId}`,
        },
      });
    });

    decorationsRef.current = editor.deltaDecorations(
      decorationsRef.current,
      newDecorations
    );
  }, [remoteUsers]);

  // Inject dynamic CSS for cursor colors
  useEffect(() => {
    const styleId = 'yjs-cursor-styles';
    let styleEl = document.getElementById(styleId);
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = styleId;
      document.head.appendChild(styleEl);
    }

    let css = '';
    remoteUsers.forEach((u) => {
      const safeId = 'u' + (u.clientId?.replace(/[^a-zA-Z0-9]/g, '') || 'x');
      const color = u.color || '#ff6b6b';
      const colorLight = u.colorLight || 'rgba(255,107,107,0.15)';

      css += `
        .yjs-cursor-${safeId} {
          border-left: 2px solid ${color} !important;
        }
        .yjs-cursor-line-${safeId} {
          background-color: ${colorLight} !important;
        }
      `;
    });

    styleEl.textContent = css;
  }, [remoteUsers]);

  // Bind Monaco to Yjs using our custom binding
  useEffect(() => {
    if (!editorRef.current || !yText || !yDoc || !editorReady || !isConnected) return;

    // Destroy previous binding (e.g. when language changes)
    if (bindingRef.current) {
      bindingRef.current.destroy();
      bindingRef.current = null;
    }

    const editor = editorRef.current;
    const model = editor.getModel();
    if (!model) return;

    // Only the HOST injects starter code to prevent N-client duplication.
    // The session key prevents React strict-mode double-mounts from injecting twice.
    const isHost = user?.uid === hostUid;
    const sessionKey = `${roomCode}-${gameStartTime}`;

    if (isHost && yText.length === 0 && prompt?.starterCode && !injectedSessions.has(sessionKey)) {
      injectedSessions.add(sessionKey);
      yDoc.transact(() => {
        yText.insert(0, prompt.starterCode);
      });
    }

    try {
      const binding = bindYTextToMonaco(yText, yDoc, editor);
      bindingRef.current = binding;
    } catch (err) {
      console.warn('Yjs binding error:', err);
    }

    return () => {
      if (bindingRef.current) {
        bindingRef.current.destroy();
        bindingRef.current = null;
      }
    };
  }, [editorReady, yText, yDoc, prompt, lang, isConnected, roomCode, gameStartTime, hostUid, user?.uid]);

  // Sync editor content to store whenever yText changes (for commit button)
  useEffect(() => {
    if (!yText) return;
    const syncToStore = () => {
      setEditorCode(yText.toString());
    };
    yText.observe(syncToStore);
    // Initial sync
    syncToStore();
    return () => yText.unobserve(syncToStore);
  }, [yText, setEditorCode]);

  // Handle editor mount
  const handleEditorMount = useCallback((editor, monaco) => {
    editorRef.current = editor;
    monacoRef.current = monaco;

    // Disable clipboard and undo shortcuts to prevent copy-paste cheating
    const KeyMod = monaco.KeyMod;
    const KeyCode = monaco.KeyCode;
    const noop = () => { };

    // Ctrl+C (Copy)
    editor.addCommand(KeyMod.CtrlCmd | KeyCode.KeyC, noop);
    // Ctrl+V (Paste)
    editor.addCommand(KeyMod.CtrlCmd | KeyCode.KeyV, noop);
    // Ctrl+A (Select All)
    editor.addCommand(KeyMod.CtrlCmd | KeyCode.KeyA, noop);
    // Ctrl+Z (Undo)
    editor.addCommand(KeyMod.CtrlCmd | KeyCode.KeyZ, noop);
    // Ctrl+X (Cut)
    editor.addCommand(KeyMod.CtrlCmd | KeyCode.KeyX, noop);
    // Ctrl+Shift+Z (Redo)
    editor.addCommand(KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyZ, noop);
    // Ctrl+Y (Redo)
    editor.addCommand(KeyMod.CtrlCmd | KeyCode.KeyY, noop);

    setEditorReady(true);
  }, []);

  // Lag sabotage
  useEffect(() => {
    if (activeSabotage === 'lag' && editorRef.current) {
      editorRef.current.updateOptions({ readOnly: true });
      const timer = setTimeout(() => {
        if (editorRef.current) editorRef.current.updateOptions({ readOnly: false });
      }, 3000);
      return () => clearTimeout(timer);
    }
  }, [activeSabotage]);

  // Typo sabotage
  useEffect(() => {
    if (activeSabotage === 'typo' && yText && yDoc) {
      const content = yText.toString();
      const syntaxChars = [';', '{', '}', '(', ')', '[', ']'];
      const positions = [];
      for (let i = 0; i < content.length; i++) {
        if (syntaxChars.includes(content[i])) positions.push(i);
      }
      const toRemove = [];
      for (let i = 0; i < Math.min(3, positions.length); i++) {
        const idx = Math.floor(Math.random() * positions.length);
        toRemove.push(positions.splice(idx, 1)[0]);
      }
      toRemove.sort((a, b) => b - a);
      if (toRemove.length > 0) {
        yDoc.transact(() => {
          toRemove.forEach(pos => yText.delete(pos, 1));
        });
      }
    }
  }, [activeSabotage, yText, yDoc]);

  // Scroll editor to a remote user's cursor line
  const scrollToUser = useCallback((ru) => {
    if (!editorRef.current || !ru.cursor) return;
    editorRef.current.revealLineInCenter(ru.cursor.lineNumber);
    editorRef.current.setPosition({
      lineNumber: ru.cursor.lineNumber,
      column: ru.cursor.column,
    });
    editorRef.current.focus();
  }, []);

  return (
    <div className="flex flex-col h-full">
      <div className="editor-container flex flex-col h-full">
        {/* Title Bar */}
        <div className="editor-header">
          <div className="flex gap-1.5">
            <div className="editor-dot bg-error" />
            <div className="editor-dot bg-tertiary-container" />
            <div className="editor-dot bg-green-400" />
          </div>
          <span className="font-mono text-xs text-on-surface-variant ml-2">
            {prompt?.title || 'mission'}.{lang === 'python' ? 'py' : lang === 'cpp' ? 'cpp' : 'js'}
          </span>
          <div className="ml-auto flex items-center gap-2">
            <span className="text-[10px] bg-surface-highest border-2 border-outline-variant rounded-lg px-2 py-1 font-mono text-on-surface">
              {lang === 'cpp' ? 'C++' : lang === 'python' ? 'Python' : 'JavaScript'}
            </span>
            <div className="flex items-center gap-1">
              <div className={`w-2 h-2 rounded-full ${isConnected ? 'bg-green-400 animate-pulse' : 'bg-red-400'}`} />
              <span className="text-[10px] font-body text-on-surface-variant">
                {isConnected ? 'SYNCED' : 'OFFLINE'}
              </span>
            </div>
          </div>
        </div>

        {/* Monaco Editor */}
        <div className="flex-1 relative overflow-hidden" style={{ backgroundColor: '#1e1e2e' }}>
          {/* Flashbang Overlay */}
          {activeSabotage === 'flashbang' && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: [0, 1, 1, 1, 0] }}
              transition={{ duration: 5, times: [0, 0.02, 0.5, 0.9, 1] }}
              className="absolute inset-0 bg-white z-30 pointer-events-none"
            />
          )}

          {/* Ghost Cursor Overlay */}
          {activeSabotage === 'ghost' && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 0.15 }}
              className="absolute inset-0 z-20 pointer-events-none"
              style={{ background: 'repeating-linear-gradient(0deg, transparent 0px, transparent 3px, rgba(100,100,200,0.1) 3px, rgba(100,100,200,0.1) 6px)' }}
            />
          )}

          <Editor
            height="100%"
            language={monacoLang}
            theme="vs-dark"
            onMount={handleEditorMount}
            options={{
              fontSize: 14,
              fontFamily: "'JetBrains Mono', 'Fira Code', 'Cascadia Code', Consolas, monospace",
              minimap: { enabled: false },
              scrollBeyondLastLine: false,
              lineNumbers: 'on',
              formatOnPaste: true,
              formatOnType: true,
              wordWrap: 'on',
              automaticLayout: true,
              padding: { top: 12 },
              cursorBlinking: 'smooth',
              cursorSmoothCaretAnimation: 'on',
              smoothScrolling: true,
              renderLineHighlight: 'all',
              bracketPairColorization: { enabled: true },
              readOnly: amGhost || false,
              tabSize: 2,
            }}
          />

          {/* Remote Cursor Name Tags — rendered as overlay with proper positioning */}
          {remoteUsers.map((ru) => ru.cursor && (
            <div
              key={ru.clientId}
              className="absolute pointer-events-none transition-all duration-200 ease-out"
              style={{
                top: `${(ru.cursor.lineNumber - 1) * 19 + 12 - 20}px`,
                left: `${60 + (ru.cursor.column - 1) * 7.8}px`,
                zIndex: 100,
              }}
            >
              {/* Name tag above cursor */}
              <div
                className="whitespace-nowrap shadow-lg"
                style={{
                  backgroundColor: ru.color,
                  color: '#fff',
                  fontSize: '10px',
                  fontWeight: 700,
                  fontFamily: "'Inter', sans-serif",
                  padding: '2px 6px',
                  borderRadius: '3px 3px 3px 0',
                  lineHeight: '14px',
                  letterSpacing: '0.02em',
                  boxShadow: `0 2px 8px ${ru.colorLight || 'rgba(0,0,0,0.3)'}`,
                }}
              >
                {ru.name}
              </div>
              {/* Cursor line indicator */}
              <div
                style={{
                  width: '2px',
                  height: '19px',
                  backgroundColor: ru.color,
                  boxShadow: `0 0 6px ${ru.color}`,
                }}
              />
            </div>
          ))}

          {/* Ghost Spectator Overlay */}
          {amGhost && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              className="absolute inset-0 z-40 flex items-center justify-center pointer-events-none"
            >
              <div className="bg-black/40 backdrop-blur-sm rounded-2xl px-8 py-5 text-center border border-purple-500/30 shadow-2xl">
                <p className="text-4xl mb-2">👻</p>
                <p className="font-display font-bold text-white text-sm">You are a Ghost</p>
                <p className="font-body text-purple-300 text-xs mt-1">Spectating — you cannot edit code</p>
              </div>
            </motion.div>
          )}
        </div>

        {/* Status Bar with User Locator */}
        <div className="flex items-center justify-between px-4 py-1.5 border-t border-gray-700" style={{ backgroundColor: '#181825' }}>
          <div className="flex items-center gap-3">
            <span className="text-[10px] font-mono text-blue-300">{lang === 'cpp' ? 'C++' : lang}</span>
            <span className="text-[10px] font-mono text-gray-500">UTF-8</span>
            <span className={`text-[10px] font-mono ${isConnected ? 'text-green-400' : 'text-red-400'}`}>
              {isConnected ? '● Yjs synced' : '○ Disconnected'}
            </span>
          </div>

          {/* User Locator — click any user to jump to their cursor */}
          <div className="flex items-center gap-2">
            {remoteUsers.map((ru) => (
              <button
                key={ru.clientId}
                onClick={() => scrollToUser(ru)}
                title={`Jump to ${ru.name} — Line ${ru.cursor?.lineNumber || '?'}`}
                className="flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-white/10 transition-colors cursor-pointer"
                style={{ border: 'none', background: 'transparent' }}
              >
                <div
                  className="w-2 h-2 rounded-full animate-pulse"
                  style={{ backgroundColor: ru.color }}
                />
                <span className="text-[10px] font-mono" style={{ color: ru.color }}>
                  {ru.name}
                </span>
                {ru.cursor && (
                  <span className="text-[9px] font-mono text-gray-500">
                    L{ru.cursor.lineNumber}
                  </span>
                )}
              </button>
            ))}
            <span className="text-[10px] font-mono text-green-400 ml-1">
              ● {1 + remoteUsers.length} editing
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
