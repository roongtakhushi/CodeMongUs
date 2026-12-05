import { create } from 'zustand';
import { toast } from 'sonner';
import { getSocket } from '../services/socket';
import {
  getUserDoc,
  updateUserProfile,
  updateUserStats,
  addMatchRecord,
  getMatchHistory,
  listenToLeaderboard,
} from '../services/firestoreService';

// Load profile from localStorage
const loadProfile = () => {
  try {
    const saved = localStorage.getItem('codemongus_profile');
    if (saved) return JSON.parse(saved);
  } catch { /* ignore localStorage */ }
  return { avatarStyle: 'bottts-neutral', avatarSeed: '', displayName: '' };
};

const useGameStore = create((set, get) => ({
  // ──────── AUTH ────────
  user: null,
  setUser: (user) => set({ user }),

  // ──────── CURRENT SCREEN ────────
  screen: 'login', // 'login' | 'lobby' | 'roleReveal' | 'game' | 'gameEnd'
  setScreen: (screen) => set({ screen }),

  // ──────── LOBBY TAB ────────
  lobbyTab: 'lobby', // 'lobby' | 'profile'
  setLobbyTab: (tab) => set({ lobbyTab: tab }),

  // ──────── PLAYER PROFILE ────────
  profile: loadProfile(),
  setProfile: (updates) => set((s) => {
    const newProfile = { ...s.profile, ...updates };
    try { localStorage.setItem('codemongus_profile', JSON.stringify(newProfile)); } catch { /* ignore */ }
    return { profile: newProfile };
  }),

  // ──────── USER STATS (from Firestore) ────────
  userStats: {
    gamesPlayed: 0, gamesWon: 0, gamesLost: 0,
    timesImpostor: 0, timesCrewmate: 0,
    impostorWins: 0, crewmateWins: 0,
    totalVotesCast: 0, correctVotes: 0,
    timesSabotaged: 0, bugReports: 0,
    totalPlayTimeMs: 0, gitXp: 0,
  },
  setUserStats: (stats) => set({ userStats: stats }),

  // ──────── MATCH HISTORY ────────
  matchHistory: [],
  setMatchHistory: (matches) => set({ matchHistory: matches }),

  // ──────── FIRESTORE ACTIONS ────────
  loadUserData: async (uid) => {
    try {
      const userData = await getUserDoc(uid);
      if (userData) {
        // Hydrate profile
        const profileUpdate = {
          displayName: userData.displayName || '',
          avatarStyle: userData.avatarStyle || 'bottts-neutral',
          avatarSeed: userData.avatarSeed || '',
        };
        set((s) => {
          const merged = { ...s.profile, ...profileUpdate };
          try { localStorage.setItem('codemongus_profile', JSON.stringify(merged)); } catch { /* ignore */ }
          return { profile: merged };
        });

        // Hydrate stats
        if (userData.stats) {
          set({ userStats: userData.stats });
        }

        // Load match history
        const matches = await getMatchHistory(uid, 20);
        set({ matchHistory: matches });
      }
    } catch (err) {
      console.error('Failed to load user data from Firestore:', err);
    }
  },

  saveProfileToFirestore: async (profileData) => {
    const { user } = get();
    if (!user?.uid) return;
    try {
      await updateUserProfile(user.uid, profileData);
    } catch (err) {
      console.error('Failed to save profile to Firestore:', err);
    }
  },

  recordGameEnd: async (matchData) => {
    const { user } = get();
    if (!user?.uid) return;
    try {
      // Determine stat increments
      const isWin = matchData.result === 'win';
      const isImpostor = matchData.role === 'impostor';
      const statUpdates = {
        gamesPlayed: 1,
        gamesWon: isWin ? 1 : 0,
        gamesLost: isWin ? 0 : 1,
        timesImpostor: isImpostor ? 1 : 0,
        timesCrewmate: isImpostor ? 0 : 1,
        impostorWins: isImpostor && isWin ? 1 : 0,
        crewmateWins: !isImpostor && isWin ? 1 : 0,
        totalPlayTimeMs: matchData.durationMs || 0,
      };

      await updateUserStats(user.uid, statUpdates);
      await addMatchRecord(user.uid, matchData);

      // Refresh local state
      const freshData = await getUserDoc(user.uid);
      if (freshData?.stats) set({ userStats: freshData.stats });
      const matches = await getMatchHistory(user.uid, 20);
      set({ matchHistory: matches });
    } catch (err) {
      console.error('Failed to record game end:', err);
    }
  },

  // ──────── ROOM ────────
  roomCode: null,
  hostUid: null,
  players: [],

  // ──────── GAME STATE ────────
  gamePhase: 'lobby',
  myRole: null,
  prompt: null,
  timerSeconds: 0,
  gameResult: null,
  testResults: null,
  gameStartTime: null,
  gameEndTaunt: null,
  xpBreakdown: null,

  // ──────── GAME SETTINGS (host-configured) ────────
  gameSettings: {
    promptId: 'random',
    timerDuration: 240,
    language: 'javascript',
  },
  setGameSettings: (updates) => set((s) => ({
    gameSettings: { ...s.gameSettings, ...updates },
  })),

  // ──────── PROMPT CATALOG ────────
  promptCatalog: [],

  // ──────── UI TOGGLES ────────
  showVoting: false,
  setShowVoting: (show) => set({ showVoting: show }),
  showImpostorPanel: false,
  toggleImpostorPanel: () => set((s) => ({ showImpostorPanel: !s.showImpostorPanel })),
  showRoleReveal: false,
  setShowRoleReveal: (show) => set({ showRoleReveal: show }),

  // ──────── EDITOR CODE (for commit) ────────
  editorCode: '',
  setEditorCode: (code) => set({ editorCode: code }),

  // ──────── COMMIT PROPOSAL ────────
  commitProposal: null, // { proposerUid, proposerName, code, votes: {uid: bool}, total, needed }
  setCommitProposal: (proposal) => set({ commitProposal: proposal }),
  commitChancesRemaining: 2,
  commitFailedToast: null,

  // ──────── SABOTAGE ────────
  activeSabotage: null,

  // ──────── VOTING ────────
  voteData: null,   // { alivePlayers, meetingNumber, duration }
  voteResult: null,  // { tally, eliminated, skipped }

  // ──────── CHAT ────────
  chatMessages: [],

  // ──────── HINTS ────────
  unlockedHints: [],

  // ──────── SHIP INTEGRITY (cosmetic) ────────
  shipIntegrity: 100,

  // ──────── PRACTICE MODE ────────
  practicePrompt: null,

  startPractice: async (promptId, language = 'javascript') => {
    try {
      const user = get().user;
      if (!user) return;
      const { auth: firebaseAuth } = await import('../config/firebase');
      const token = await firebaseAuth.currentUser?.getIdToken();
      const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3000';
      const res = await fetch(`${API_URL}/api/practice/prompt/${promptId}?language=${language}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (data.success) {
        set({ practicePrompt: data.prompt, screen: 'practice' });
      }
    } catch (err) {
      console.error('Failed to start practice:', err);
    }
  },

  // ──────── LEADERBOARD ────────
  globalLeaderboard: [],
  _leaderboardUnsub: null,

  startLeaderboardListener: () => {
    const { _leaderboardUnsub } = get();
    if (_leaderboardUnsub) return; // already listening
    const unsub = listenToLeaderboard((leaders) => {
      set({ globalLeaderboard: leaders });
    });
    set({ _leaderboardUnsub: unsub });
  },

  stopLeaderboardListener: () => {
    const { _leaderboardUnsub } = get();
    if (_leaderboardUnsub) {
      _leaderboardUnsub();
      set({ _leaderboardUnsub: null });
    }
  },

  // ──────── MATCH HIGHLIGHTS (post-game) ────────
  matchHighlights: [],

  // ═══════════════════════════════════════════════
  //  SOCKET ACTIONS — emit events to the server
  // ═══════════════════════════════════════════════

  createRoom: async (username) => {
    let socket = getSocket();
    if (!socket) {
      const { auth: firebaseAuth } = await import('../config/firebase');
      const token = await firebaseAuth.currentUser?.getIdToken();
      if (token) {
        const { connectSocket } = await import('../services/socket');
        socket = connectSocket(token);
        get().initSocketListeners();
      }
    }
    if (!socket) {
      toast.error('Not connected to server. Please refresh and try again.');
      return;
    }
    const emitCreate = () => {
      socket.emit('room:create', { username }, (res) => {
        if (res?.success) {
          set({
            roomCode: res.roomCode,
            screen: 'lobby',
            hostUid: res.state.hostUid,
            players: res.state.players,
          });
        } else {
          console.error('Create room failed:', res?.error);
          toast.error(res?.error || 'Failed to create room');
        }
      });
    };
    if (socket.connected) {
      emitCreate();
    } else {
      toast.info('Connecting to game server...');
      socket.once('connect', emitCreate);
    }
  },

  joinRoom: async (rawCode, username) => {
    let roomCode = String(rawCode || '').trim();
    // Allow pasting a full share URL like https://.../?room=BUG-BUG-14
    try {
      if (roomCode.includes('room=')) {
        const parsed = new URL(roomCode.startsWith('http') ? roomCode : `https://x.com/${roomCode}`);
        roomCode = parsed.searchParams.get('room') || roomCode;
      }
    } catch { /* keep raw */ }
    roomCode = roomCode.trim().toUpperCase();
    if (!roomCode) {
      toast.error('Please enter a room code');
      return;
    }

    let socket = getSocket();
    if (!socket) {
      const { auth: firebaseAuth } = await import('../config/firebase');
      const token = await firebaseAuth.currentUser?.getIdToken();
      if (token) {
        const { connectSocket } = await import('../services/socket');
        socket = connectSocket(token);
        get().initSocketListeners();
      }
    }
    if (!socket) {
      toast.error('Not connected to server. Please refresh and try again.');
      return;
    }

    const emitJoin = () => {
      socket.emit('room:join', { roomCode, username }, (res) => {
        if (res?.success) {
          set({
            roomCode,
            screen: 'lobby',
            hostUid: res.state.hostUid,
            players: res.state.players,
          });
        } else {
          console.error('Join room failed:', res?.error);
          toast.error(res?.error || 'Failed to join room');
        }
      });
    };

    if (socket.connected) {
      emitJoin();
    } else {
      toast.info('Connecting to game server...');
      socket.once('connect', emitJoin);
    }
  },

  leaveRoom: () => {
    const socket = getSocket();
    if (!socket) return;
    socket.emit('room:leave', null, () => {
      set({ roomCode: null, screen: 'lobby', players: [], hostUid: null, myRole: null, prompt: null, chatMessages: [] });
    });
  },

  leaveGame: () => {
    const socket = getSocket();
    if (!socket) return;
    socket.emit('game:leave', null, () => {
      set({
        roomCode: null, screen: 'lobby', players: [], hostUid: null,
        myRole: null, prompt: null, chatMessages: [],
        commitProposal: null, editorCode: '',
        showVoting: false, showImpostorPanel: false,
        gameResult: null, testResults: null,
      });
    });
  },

  startGame: () => {
    const socket = getSocket();
    if (!socket) return;
    const { gameSettings } = get();
    socket.emit('game:start', gameSettings, (res) => {
      if (!res.success) {
        toast.error(res.error || 'Failed to start game');
      }
    });
  },

  reportBug: () => {
    const socket = getSocket();
    if (!socket) return;
    socket.emit('game:reportBug', null, (res) => {
      if (!res.success) console.error('Report bug failed:', res.error);
    });
  },

  castVote: (targetUid) => {
    const socket = getSocket();
    if (!socket) return;
    socket.emit('vote:cast', { targetUid }, (res) => {
      if (!res.success) console.error('Vote failed:', res.error);
    });
  },

  skipVote: () => {
    const socket = getSocket();
    if (!socket) return;
    socket.emit('vote:skip', null, (res) => {
      if (!res.success) console.error('Skip vote failed:', res.error);
    });
  },

  useSabotage: (abilityId) => {
    const socket = getSocket();
    if (!socket) return;
    socket.emit('sabotage:use', { abilityId }, (res) => {
      if (!res.success) {
        toast.error(res.error || 'Sabotage failed');
      }
    });
  },

  sendChat: (message) => {
    const socket = getSocket();
    if (!socket) return;
    socket.emit('chat:send', { message });
  },

  sendGhostChat: (message) => {
    const socket = getSocket();
    if (!socket) return;
    socket.emit('chat:ghostMessage', { message });
  },

  submitCode: (code) => {
    const socket = getSocket();
    if (!socket) return;
    socket.emit('game:submitCode', { code });
  },

  proposeCommit: () => {
    const socket = getSocket();
    if (!socket) return;
    const { editorCode } = get();
    socket.emit('commit:propose', { code: editorCode });
  },

  respondToCommitProposal: (approve) => {
    const socket = getSocket();
    if (!socket) return;
    socket.emit('commit:respond', { approve });
  },

  requestHint: () => {
    const socket = getSocket();
    if (!socket) return;
    socket.emit('game:requestHint', null, (res) => {
      if (!res.success) {
        console.log(res.error || 'No more hints');
      }
    });
  },

  fetchPrompts: () => {
    const socket = getSocket();
    if (!socket) return;
    socket.emit('prompts:list', null, (res) => {
      if (res?.prompts) {
        set({ promptCatalog: res.prompts });
      }
    });
  },

  // ═══════════════════════════════════════════════
  //  SOCKET LISTENERS — called once after connect
  // ═══════════════════════════════════════════════

  initSocketListeners: () => {
    const socket = getSocket();
    if (!socket || socket._codemongusListenersAttached) return;
    socket._codemongusListenersAttached = true;

    // Full state sync
    socket.on('game:state', (state) => {
      const currentScreen = get().screen;
      // Don't overwrite players on gameEnd — game:end already set them WITH role data
      const updates = {
        hostUid: state.hostUid,
        roomCode: state.roomCode,
        timerSeconds: state.timerRemaining,
        gamePhase: state.phase || get().gamePhase,
      };
      if (currentScreen !== 'gameEnd') {
        updates.players = state.players;
      }
      set(updates);
    });

    // Role reveal (private per-player)
    socket.on('game:roleReveal', ({ role, prompt }) => {
      set({ myRole: role, prompt, screen: 'roleReveal', showRoleReveal: true, commitChancesRemaining: 2 });
      // After reveal animation, transition to game
      setTimeout(() => {
        set({ screen: 'game', showRoleReveal: false });
      }, 4500);
    });

    // Settings sync (lobby)
    socket.on('room:settingsUpdated', (settings) => {
      set((s) => ({ gameSettings: { ...s.gameSettings, ...settings } }));
    });

    // Coding phase start
    socket.on('game:codingStart', ({ prompt, duration, language }) => {
      const updates = {
        prompt,
        screen: 'game',
        gamePhase: 'coding',
        timerSeconds: duration,
        gameStartTime: Date.now(),
        showVoting: false,
        voteResult: null,
      };
      if (language) {
        updates.gameSettings = { ...get().gameSettings, language };
      }
      set(updates);
    });

    // Commit failed — update chances remaining and show toast with taunt
    socket.on('game:commitFailed', ({ chancesLeft, message, taunt }) => {
      const toastText = taunt ? `${message} — "${taunt}"` : message;
      set({ commitChancesRemaining: chancesLeft ?? 0, commitFailedToast: toastText });
      // Auto-clear toast after 5s
      setTimeout(() => set({ commitFailedToast: null }), 5000);
    });

    // Timer tick
    socket.on('timer:tick', ({ seconds }) => {
      set({ timerSeconds: seconds });
    });

    // Voting start
    socket.on('game:votingStart', ({ meetingNumber, duration, alivePlayers }) => {
      set({
        gamePhase: 'voting',
        showVoting: true,
        voteData: { alivePlayers, meetingNumber, duration },
        voteResult: null,
      });
    });

    // Vote update (anonymous count)
    socket.on('game:voteUpdate', (_data) => {
      // Could display a "X/Y voted" indicator
    });

    // Vote result
    socket.on('game:voteResult', (result) => {
      set({ voteResult: result });
      // Keep voting modal open for 3s to match server transition, then close
      setTimeout(() => {
        set({ showVoting: false, voteResult: null });
      }, 3000);
    });

    // Meeting called
    socket.on('game:meetingCalled', ({ calledBy }) => {
      console.log(`🚨 Meeting called by ${calledBy.username}`);
    });

    // Build phase
    socket.on('game:buildStart', () => {
      set({ gamePhase: 'build', showVoting: false });
    });

    // Game end
    socket.on('game:end', ({ winner, players, testResults, matchHighlights, taunt, xpResults }) => {
      // Find current user's XP breakdown
      const { user: currentUser } = get();
      const myXp = currentUser?.uid && xpResults ? xpResults[currentUser.uid] : null;

      set({
        gameResult: winner,
        players,
        testResults,
        matchHighlights: matchHighlights || [],
        gameEndTaunt: taunt || null,
        xpBreakdown: myXp || null,
        screen: 'gameEnd',
        showVoting: false,
        showImpostorPanel: false,
      });

      // Stats are written server-side by processPostGame.
      // Refresh local copy after a short delay so the server writes have settled.
      if (currentUser?.uid) {
        setTimeout(() => get().loadUserData(currentUser.uid), 3000);
      }
    });

    // Host changed
    socket.on('game:hostChanged', ({ newHostUid }) => {
      set({ hostUid: newHostUid });
    });

    // Chat
    socket.on('chat:message', (msg) => {
      set((s) => ({ chatMessages: [...s.chatMessages, msg] }));
    });

    // Ghost Chat (eliminated players only)
    socket.on('chat:ghostMessage', (msg) => {
      set((s) => ({ chatMessages: [...s.chatMessages, { ...msg, isGhost: true }] }));
    });

    // Chat history on reconnection
    socket.on('chat:history', (messages) => {
      set({ chatMessages: messages });
    });

    // ──── SABOTAGE EFFECTS (received by crewmates) ────
    socket.on('sabotage:flashbang', ({ duration }) => {
      set({ activeSabotage: 'flashbang' });
      setTimeout(() => set({ activeSabotage: null }), duration);
    });
    socket.on('sabotage:typo', () => {
      set({ activeSabotage: 'typo' });
      setTimeout(() => set({ activeSabotage: null }), 500);
    });
    socket.on('sabotage:ghost', ({ duration }) => {
      set({ activeSabotage: 'ghost' });
      setTimeout(() => set({ activeSabotage: null }), duration);
    });
    socket.on('sabotage:lag', ({ duration }) => {
      set({ activeSabotage: 'lag' });
      setTimeout(() => set({ activeSabotage: null }), duration);
    });

    // Sabotage confirmed (received by impostor)
    socket.on('sabotage:confirmed', ({ ability, cooldown }) => {
      console.log(`🔧 Sabotage ${ability} confirmed. Cooldown: ${cooldown}s`);
    });

    // Player disconnected
    socket.on('player:disconnected', ({ username }) => {
      console.log(`⚠️ ${username} disconnected`);
    });

    // Player voluntarily left mid-game
    socket.on('player:left', ({ uid }) => {
      set((s) => ({
        players: s.players.map(p => p.uid === uid ? { ...p, status: 'left' } : p),
      }));
    });

    // Game forcibly ended (player left making game unviable)
    socket.on('game:forceEnd', ({ reason, winner }) => {
      set({ gameResult: { winner, reason, forced: true } });
    });

    // Hint received (static catalog hints)
    socket.on('game:hintReceived', ({ hint, hintNumber, totalHints }) => {
      set((s) => ({
        unlockedHints: [...s.unlockedHints, { hint, hintNumber, totalHints }],
      }));
    });

    // Oracle hint received (AI-driven)
    socket.on('game:oracleHint', ({ hint, hintNumber, requestedBy, timeCost }) => {
      set((s) => ({
        unlockedHints: [...s.unlockedHints, {
          hint,
          hintNumber,
          isOracle: true,
          requestedBy,
          timeCost,
        }],
      }));
    });

    // ──── COMMIT PROPOSAL (consensus) ────
    socket.on('commit:proposed', (proposal) => {
      set({ commitProposal: proposal });
    });

    socket.on('commit:update', (update) => {
      set((s) => {
        if (!s.commitProposal) return {};
        return { commitProposal: { ...s.commitProposal, ...update } };
      });
    });

    socket.on('commit:result', ({ approved, message }) => {
      console.log(approved ? '✅ Commit approved and submitted!' : '❌ Commit rejected:', message);
      // Stamp a result onto the proposal so the modal can display it
      set((s) => ({
        commitProposal: s.commitProposal
          ? { ...s.commitProposal, result: { approved, message } }
          : null,
      }));
      // Clear the proposal after 3s so users can read the outcome
      setTimeout(() => set({ commitProposal: null }), 3000);
    });
  },
}));

export default useGameStore;
