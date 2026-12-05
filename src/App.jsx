import { useEffect, useState, lazy, Suspense } from 'react';
import { AnimatePresence } from 'framer-motion';
import { Toaster } from 'sonner';
import { onAuthStateChanged } from 'firebase/auth';
import { auth as firebaseAuth } from './config/firebase';
import { connectSocket, disconnectSocket } from './services/socket';
import { createUserDoc } from './services/firestoreService';
import useGameStore from './store/gameStore';
import LoginScreen from './components/auth/LoginScreen';
import './styles/globals.css';

const LobbyScreen = lazy(() => import('./components/lobby/LobbyScreen'));
const RoleReveal = lazy(() => import('./components/game/RoleReveal'));
const GameScreen = lazy(() => import('./components/game/GameScreen'));
const GameEndScreen = lazy(() => import('./components/game/GameEndScreen'));
const PracticeScreen = lazy(() => import('./components/practice/PracticeScreen'));

export default function App() {
  const { screen, setScreen, setUser, toggleImpostorPanel, initSocketListeners, loadUserData } = useGameStore();
  const [authReady, setAuthReady] = useState(false);

  // Firebase auth state listener — also reconnects socket for returning users
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(firebaseAuth, async (firebaseUser) => {
      if (firebaseUser) {
        const userData = {
          uid: firebaseUser.uid,
          email: firebaseUser.email,
          name: firebaseUser.displayName || 'Player',
          picture: firebaseUser.photoURL,
          isAnonymous: firebaseUser.isAnonymous,
        };
        setUser(userData);

        // Always ensure socket is connected (covers page refresh & link paste)
        try {
          const token = await firebaseUser.getIdToken();
          connectSocket(token);
          initSocketListeners();
        } catch (err) {
          console.error('Socket reconnect failed:', err);
        }

        // Ensure user doc exists before reading stats (non-fatal if Firestore rules block client write)
        try {
          await createUserDoc(firebaseUser.uid, {
            displayName: firebaseUser.displayName || 'Player',
            email: firebaseUser.email || '',
          });
          await loadUserData(firebaseUser.uid);
        } catch (err) {
          console.warn('Firestore user sync warning:', err.message);
        }

        // If we're still on the login screen, move to lobby
        const currentScreen = useGameStore.getState().screen;
        if (currentScreen === 'login') {
          setScreen('lobby');
        }
      } else {
        setUser(null);
        disconnectSocket();
        setScreen('login');
      }
      setAuthReady(true);
    });
    return () => unsubscribe();
  }, [setUser, setScreen, loadUserData]); // eslint-disable-line react-hooks/exhaustive-deps

  // Handle login: get token → connect socket → register listeners
  const handleLogin = async (firebaseUser, explicitName) => {
    try {
      const displayName = explicitName || firebaseUser.displayName || 'Player';
      const token = await firebaseUser.getIdToken();
      connectSocket(token);

      setUser({
        uid: firebaseUser.uid,
        email: firebaseUser.email,
        name: displayName,
        picture: firebaseUser.photoURL,
        isAnonymous: firebaseUser.isAnonymous,
      });

      // Register all socket event listeners
      initSocketListeners();

      // Create/update user doc in Firestore BEFORE loading (non-fatal)
      try {
        await createUserDoc(firebaseUser.uid, {
          displayName,
          email: firebaseUser.email || '',
        });
        await loadUserData(firebaseUser.uid);
      } catch (err) {
        console.warn('Firestore login sync warning:', err.message);
      }

      // Sync profile with backend
      fetch(`${import.meta.env.VITE_API_URL || 'http://localhost:3000'}/api/auth/profile`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
        },
        body: JSON.stringify({ username: displayName }),
      }).catch(() => {});

      setScreen('lobby');
    } catch (err) {
      console.error('Login flow failed:', err);
    }
  };

  // Ctrl+I to toggle Impostor panel
  useEffect(() => {
    const handler = (e) => {
      if (e.ctrlKey && e.key === 'i') {
        e.preventDefault();
        toggleImpostorPanel();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [toggleImpostorPanel]);

  // Cleanup socket on unmount
  useEffect(() => {
    return () => disconnectSocket();
  }, []);

  if (!authReady) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-surface">
        <div className="text-center">
          <span className="text-4xl block mb-3 animate-bounce">🎮</span>
          <p className="font-display font-bold text-on-surface-variant">Loading...</p>
        </div>
      </div>
    );
  }

  return (
    <>
      <Toaster
        position="top-center"
        richColors
        toastOptions={{
          style: {
            border: '3px solid #161b26',
            borderRadius: '1rem',
            boxShadow: '4px 4px 0px #161b26',
          },
        }}
      />
      <Suspense
        fallback={
          <div className="min-h-screen flex items-center justify-center bg-surface">
            <div className="text-center">
              <span className="text-4xl block mb-3 animate-bounce">🎮</span>
              <p className="font-display font-bold text-on-surface-variant">Loading module...</p>
            </div>
          </div>
        }
      >
        <AnimatePresence mode="wait">
          {screen === 'login' && <LoginScreen key="login" onLogin={handleLogin} />}
          {screen === 'lobby' && <LobbyScreen key="lobby" />}
          {screen === 'roleReveal' && <RoleReveal key="roleReveal" />}
          {screen === 'game' && <GameScreen key="game" />}
          {screen === 'gameEnd' && <GameEndScreen key="gameEnd" />}
          {screen === 'practice' && <PracticeScreen key="practice" />}
        </AnimatePresence>
      </Suspense>
    </>
  );
}
