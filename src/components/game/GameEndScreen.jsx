import { useEffect } from 'react';
import { motion } from 'framer-motion';
import confetti from 'canvas-confetti';
import Avatar from '../common/Avatar';
import Button from '../common/Button';
import useGameStore from '../../store/gameStore';
import { getRankForXp, getXpProgress } from '../../utils/rankUtils';

export default function GameEndScreen() {
  const { gameResult, players, testResults, matchHighlights, myRole, gameEndTaunt, xpBreakdown, userStats } = useGameStore();
  const isCrewmateWin = gameResult === 'crewmates';
  const didWin = (myRole === 'impostor' && gameResult === 'impostor') ||
                 (myRole === 'crewmate' && gameResult === 'crewmates');

  useEffect(() => {
    if (!didWin) return;
    const colors = isCrewmateWin ? ['#0e2bcf', '#22c55e', '#facc15'] : ['#ba0209', '#ff7766', '#facc15'];
    confetti({ particleCount: 90, spread: 75, origin: { y: 0.6 }, colors });
    const t = setTimeout(() => {
      confetti({ particleCount: 60, angle: 60, spread: 55, origin: { x: 0 }, colors });
      confetti({ particleCount: 60, angle: 120, spread: 55, origin: { x: 1 }, colors });
    }, 350);
    return () => clearTimeout(t);
  }, [didWin, isCrewmateWin]);

  const currentXp = (userStats?.gitXp || 0);
  const rank = getRankForXp(currentXp);
  const progress = getXpProgress(currentXp);

  // Check if player ranked up (XP before this game was below current rank threshold)
  const xpBefore = currentXp - (xpBreakdown?.total || 0);
  const rankBefore = getRankForXp(Math.max(0, xpBefore));
  const didRankUp = rank.level > rankBefore.level;

  const handlePlayAgain = () => {
    useGameStore.setState({
      gameResult: null,
      myRole: null,
      prompt: null,
      testResults: null,
      matchHighlights: [],
      gameEndTaunt: null,
      xpBreakdown: null,
      unlockedHints: [],
      activeSabotage: null,
      showVoting: false,
      showImpostorPanel: false,
      chatMessages: [],
      roomCode: null,
      players: [],
      screen: 'lobby',
      gameStartTime: null,
    });
  };

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      className="min-h-screen flex items-center justify-center p-6"
      style={{
        background: isCrewmateWin
          ? 'linear-gradient(160deg, #e9f1ff 0%, #caceff 100%)'
          : 'linear-gradient(160deg, #f3f6ff 0%, #ffefed 100%)',
      }}
    >
      <motion.div
        initial={{ scale: 0.8, y: 40 }}
        animate={{ scale: 1, y: 0 }}
        transition={{ type: 'spring', damping: 15 }}
        className="max-w-2xl w-full"
      >
        <div className="card !shadow-chunky-lg text-center">
          <motion.div
            initial={{ scale: 0, rotate: -15 }}
            animate={{ scale: 1, rotate: 0 }}
            transition={{ delay: 0.3, type: 'spring', damping: 10 }}
            className="text-8xl mb-6"
          >
            {isCrewmateWin ? '🏆' : '💀'}
          </motion.div>

          <motion.h1
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.5 }}
            className={`font-display font-extrabold text-4xl md:text-5xl mb-3
              ${isCrewmateWin ? 'text-secondary' : 'text-primary'}`}
            style={{
              textShadow: isCrewmateWin ? '3px 3px 0px #001aa4' : '3px 3px 0px #4f0001',
            }}
          >
            {isCrewmateWin ? 'CREWMATES WIN!' : 'IMPOSTOR WINS!'}
          </motion.h1>

          <motion.p
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ delay: 0.7 }}
            className="font-body text-on-surface-variant text-lg mb-3 italic"
          >
            {gameEndTaunt
              ? `"${gameEndTaunt}"`
              : isCrewmateWin
                ? 'The code was protected. The ship sails on.'
                : 'The codebase has been compromised. Mission failed.'}
          </motion.p>

          {/* GitXP Breakdown */}
          {xpBreakdown && (
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.75 }}
              className="mb-6 p-4 rounded-xl border-3 border-on-surface bg-surface-low"
            >
              <h3 className="font-display font-bold text-sm mb-3 uppercase tracking-wider text-on-surface-variant flex items-center justify-center gap-2">
                ⚡ GitXP Earned
              </h3>
              <div className="space-y-1.5">
                {xpBreakdown.breakdown.map((item, i) => (
                  <motion.div
                    key={i}
                    initial={{ opacity: 0, x: -20 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ delay: 0.8 + i * 0.08 }}
                    className="flex items-center justify-between text-sm font-mono"
                  >
                    <span className="text-on-surface-variant">{item.label}</span>
                    <span className={`font-bold ${item.xp >= 0 ? 'text-secondary' : 'text-primary'}`}>
                      {item.xp >= 0 ? '+' : ''}{item.xp}
                    </span>
                  </motion.div>
                ))}
              </div>
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: 0.8 + xpBreakdown.breakdown.length * 0.08 }}
                className="mt-3 pt-3 border-t-2 border-outline-variant flex items-center justify-between"
              >
                <span className="font-display font-extrabold text-lg text-on-surface">Total</span>
                <span className="font-display font-extrabold text-2xl text-secondary">+{xpBreakdown.total} XP</span>
              </motion.div>

              {/* Current Rank + Progress */}
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: 1 + xpBreakdown.breakdown.length * 0.08 }}
                className="mt-4 flex items-center gap-3"
              >
                <span className="text-2xl">{rank.badge}</span>
                <div className="flex-1">
                  <div className="flex items-center justify-between mb-1">
                    <span className="font-display font-bold text-xs text-on-surface">{rank.title}</span>
                    {progress.nextRank && (
                      <span className="font-body text-[10px] text-on-surface-variant">
                        {currentXp} / {progress.nextRank.xpRequired} XP
                      </span>
                    )}
                  </div>
                  <div className="h-2.5 bg-surface-container rounded-full border border-outline-variant overflow-hidden">
                    <motion.div
                      initial={{ width: 0 }}
                      animate={{ width: `${progress.percent}%` }}
                      transition={{ duration: 1, delay: 1.2 + xpBreakdown.breakdown.length * 0.08 }}
                      className="h-full rounded-full"
                      style={{ background: 'linear-gradient(90deg, #3046e3, #caceff)' }}
                    />
                  </div>
                </div>
              </motion.div>

              {/* Rank Up Celebration */}
              {didRankUp && (
                <motion.div
                  initial={{ scale: 0, rotate: -10 }}
                  animate={{ scale: 1, rotate: 0 }}
                  transition={{ delay: 1.5, type: 'spring', damping: 8 }}
                  className="mt-4 py-3 px-4 rounded-xl border-3 border-secondary bg-secondary-container/40 flex items-center justify-center gap-3"
                >
                  <span className="text-3xl">{rank.badge}</span>
                  <div>
                    <p className="font-display font-extrabold text-sm text-secondary">🎉 RANK UP!</p>
                    <p className="font-body text-xs text-on-surface-variant">
                      You are now a <strong>{rank.title}</strong>!
                    </p>
                  </div>
                </motion.div>
              )}
            </motion.div>
          )}

          {/* Test Results */}
          {testResults && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ delay: 0.8 }}
              className="mb-6 p-4 rounded-xl border-3 border-on-surface bg-surface-low"
            >
              <p className="font-display font-bold text-sm mb-2">
                Test Results: {testResults.passed}/{testResults.total} passed
              </p>
              {testResults.results?.filter(r => r.visible).map((r, i) => (
                <div key={i} className={`text-xs font-mono p-2 rounded mb-1 ${r.passed ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'}`}>
                  {r.passed ? '✅' : '❌'} {r.input} → {r.actual}
                </div>
              ))}
            </motion.div>
          )}

          {/* Match Highlights / Superlatives */}
          {matchHighlights && matchHighlights.length > 0 && (
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.85 }}
              className="mb-6"
            >
              <h3 className="font-display font-bold text-sm mb-4 uppercase tracking-wider text-on-surface-variant">
                ⭐ Match Highlights
              </h3>
              <div className="grid grid-cols-2 gap-3">
                {matchHighlights.map((h, i) => (
                  <motion.div
                    key={i}
                    initial={{ opacity: 0, scale: 0.8 }}
                    animate={{ opacity: 1, scale: 1 }}
                    transition={{ delay: 0.9 + i * 0.1 }}
                    className="flex items-center gap-3 p-3 rounded-xl border-2 border-outline-variant bg-surface-lowest"
                  >
                    <span className="text-2xl">{h.emoji}</span>
                    <div className="text-left flex-1 min-w-0">
                      <p className="font-display font-bold text-xs text-on-surface">{h.title}</p>
                      <p className="font-body text-[10px] text-on-surface-variant truncate">
                        {h.username} • {h.value}
                      </p>
                    </div>
                  </motion.div>
                ))}
              </div>
            </motion.div>
          )}

          {/* Role Reveals */}
          <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.9 }}>
            <h3 className="font-display font-bold text-sm mb-4 uppercase tracking-wider text-on-surface-variant">
              Role Reveals
            </h3>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {players.map((player, i) => (
                <motion.div
                  key={player.uid || i}
                  initial={{ opacity: 0, scale: 0.8 }}
                  animate={{ opacity: 1, scale: 1 }}
                  transition={{ delay: 1 + i * 0.1 }}
                  className={`flex flex-col items-center gap-2 p-3 rounded-xl border-3 
                    ${player.role === 'impostor' ? 'border-primary bg-primary-container/20' : 'border-on-surface bg-surface-lowest'}
                    ${player.status === 'eliminated' ? 'opacity-50' : ''}`}
                >
                  <Avatar name={player.username || player.name} size={44} />
                  <p className="font-display font-bold text-xs truncate w-full text-center">{player.username || player.name}</p>
                  <span className={`text-[10px] font-display font-bold px-2 py-0.5 rounded-full
                    ${player.role === 'impostor' ? 'bg-primary text-on-primary' : 'bg-secondary text-on-secondary'}`}>
                    {player.role === 'impostor' ? '🗡️ IMPOSTOR' : '🛡️ CREW'}
                  </span>
                  {player.status === 'eliminated' && (
                    <span className="text-[9px] text-error">ELIMINATED</span>
                  )}
                </motion.div>
              ))}
            </div>
          </motion.div>

          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 1.5 }} className="mt-8 flex flex-col items-center gap-3">
            <div className={`text-sm font-display font-bold px-4 py-2 rounded-full border-2 border-on-surface
              ${didWin ? 'bg-secondary-container text-secondary' : 'bg-primary-container text-primary'}`}>
              {didWin ? '🎉 Victory! Stats saved to your profile.' : '💀 Defeated. Better luck next time!'}
            </div>
            <Button variant="primary" size="lg" icon="🔄" onClick={handlePlayAgain}>
              Play Again
            </Button>
          </motion.div>
        </div>
      </motion.div>
    </motion.div>
  );
}

