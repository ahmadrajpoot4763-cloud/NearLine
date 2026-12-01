import React from 'react';

export const AmbientBackground: React.FC = () => {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden select-none"
    >
      {/* Cosmic obsidian dark base / soft lavender pearl light base */}
      <div className="absolute inset-0 bg-gradient-to-b from-violet-50 via-[#f8f7ff] to-indigo-50/70 dark:from-[#08080f] dark:via-[#0b0c16] dark:to-[#07070d]" />

      {/* Luminous Top Celestial Violet-Indigo Orb Glow */}
      <div
        className="animate-aurora-3 absolute -top-[340px] sm:-top-[420px] left-1/2 -translate-x-1/2 h-[620px] w-[860px] sm:h-[760px] sm:w-[1160px] rounded-full opacity-45 dark:opacity-90 blur-2xl"
        style={{
          background:
            'radial-gradient(circle at 50% 62%, rgba(139, 92, 246, 0.72), rgba(99, 102, 241, 0.45) 45%, rgba(67, 56, 202, 0.16) 68%, transparent 80%)',
        }}
      />

      {/* Crisp inner luminous violet horizon rim */}
      <div
        className="absolute -top-[420px] sm:-top-[500px] left-1/2 -translate-x-1/2 h-[560px] w-[720px] sm:h-[680px] sm:w-[960px] rounded-full opacity-35 dark:opacity-75"
        style={{
          background:
            'radial-gradient(circle at 50% 72%, rgba(167, 139, 250, 0.58), rgba(109, 40, 217, 0.36) 52%, transparent 74%)',
          boxShadow: '0 20px 100px rgba(124, 58, 237, 0.45)',
        }}
      />

      {/* Drifting secondary ambient auroras */}
      <div
        className="animate-aurora-1 absolute -top-[14%] -left-[12%] h-[54vw] w-[54vw] max-h-[600px] max-w-[600px] rounded-full blur-3xl opacity-40 dark:opacity-35"
        style={{
          background:
            'radial-gradient(circle at 35% 35%, rgba(124, 58, 237, 0.45), rgba(79, 70, 229, 0.22) 55%, transparent 76%)',
        }}
      />

      <div
        className="animate-aurora-2 absolute -bottom-[22%] -right-[10%] h-[58vw] w-[58vw] max-h-[640px] max-w-[640px] rounded-full blur-3xl opacity-35 dark:opacity-30"
        style={{
          background:
            'radial-gradient(circle at 60% 60%, rgba(99, 102, 241, 0.36), rgba(168, 85, 247, 0.2) 50%, transparent 75%)',
        }}
      />

      <div
        className="animate-aurora-4 absolute bottom-[12%] left-[14%] h-[36vw] w-[36vw] max-h-[420px] max-w-[420px] rounded-full blur-3xl opacity-25 dark:opacity-20"
        style={{
          background:
            'radial-gradient(circle at 45% 55%, rgba(139, 92, 246, 0.28), rgba(56, 189, 248, 0.14) 54%, transparent 75%)',
        }}
      />
    </div>
  );
};
