import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: {
          950: '#0a0a0a',
          900: '#0d0d0d',
          850: '#121212',
          800: '#161616',
          750: '#1b1b1b',
          700: '#222',
          600: '#2a2a2a',
          500: '#3a3a3a',
          400: '#8a8a8a',
          300: '#b5b5b5',
          200: '#d6d6d6',
          100: '#f2f2f2',
        },
        accent: {
          500: '#e34b4b',
          400: '#ff6b6b',
        },
      },
      fontFamily: {
        mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'Consolas', 'monospace'],
      },
    },
  },
  plugins: [],
};
export default config;
