import Image from "next/image";
import CafeWait from "./cafeWait";
import baristas from "./brand/new-year-baristas.webp";
import styles from "./NewYearLoading.module.css";

const star = "M0 -12 Q1 -1 9 0 Q1 1 0 12 Q-1 1 -9 0 Q-1 -1 0 -12";
const trail = "M202 207 C145 238 76 250 12 214 S-52 160 -82 165";

export default function NewYearLoading({ steps }: { steps: string[] }) {
  return (
    <main className={styles.sky}>
      <div className={styles.snow} aria-hidden="true" />
      <div className={styles.flight} aria-hidden="true">
        <svg className={styles.stars} viewBox="0 0 440 225" fill="currentColor">
          <defs>
            <linearGradient id="sheep-glow">
              <stop stopColor="currentColor" stopOpacity="0" />
              <stop offset=".5" stopColor="currentColor" />
              <stop offset="1" stopColor="#fff8ec" />
            </linearGradient>
          </defs>
          <g fill="none" stroke="url(#sheep-glow)" strokeLinecap="round">
            <path d={trail} opacity=".45" />
            <path className={styles.streak} d={trail} pathLength="100" strokeWidth="2" strokeDasharray="14 4 2 30" />
            <path className={styles.dust} d="M152 210 Q60 228 -9 182 T-78 138" pathLength="100" strokeWidth="3" strokeDasharray=".1 4.9 .1 9.9 .1 9.9" />
          </g>
          {[-0.3, -0.9, -1.5].map(delay => (
            <g key={delay} className={styles.spark} style={{ offsetPath: `path("${trail}")`, animationDelay: `${delay}s` }}>
              <path d={star} transform="scale(.72)" />
            </g>
          ))}
          <g className={styles.twinkle}>
            <path d={star} transform="translate(215 42)" />
            <path d={star} transform="translate(-27 95) scale(.8)" />
            <path d={star} transform="translate(420 212) scale(.9)" />
          </g>
          <circle cx="28" cy="-9" r="2" />
          <circle cx="288" cy="2" r="2" />
          <circle cx="449" cy="112" r="2.5" />
          <circle cx="-9" cy="163" r="2" />
          <circle cx="378" cy="201" r="1.5" />
        </svg>
        <Image className={styles.baristas} src={baristas} alt="" loading="eager" fetchPriority="high" unoptimized />
      </div>
      <p className={styles.greeting} lang="en">Happy New Year</p>
      <p className={styles.year}>2027 양의 해</p>
      <div className={styles.wordmark}>coffee<span>Tide</span></div>
      <CafeWait steps={steps} interval={1100} />
    </main>
  );
}
