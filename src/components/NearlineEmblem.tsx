import React from 'react';

interface NearlineEmblemProps {
  className?: string;
}

export const NearlineEmblem: React.FC<NearlineEmblemProps> = ({ className = 'h-7 w-7' }) => {
  const rays = Array.from({ length: 12 }, (_, i) => i * 30);

  return (
    <svg
      viewBox="0 0 48 48"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      {rays.map((deg) => (
        <rect
          key={deg}
          x="22"
          y="4"
          width="4"
          height="13"
          rx="2"
          fill="currentColor"
          transform={`rotate(${deg} 24 24)`}
        />
      ))}
    </svg>
  );
};
