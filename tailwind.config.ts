import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: {
          950: '#07070a',
          900: '#0b0b10',
          850: '#101016',
          800: '#16161c',
          750: '#1b1b22',
          700: '#22222b',
          600: '#2a2a35',
          500: '#3a3a46',
          400: '#5e5e68',
          300: '#8f8f98',
          200: '#c6c6ce',
          100: '#f1f1f4',
          '0': '#ffffff',
          '1': '#f1f1f4',
          '2': '#c6c6ce',
          '3': '#8f8f98',
          '4': '#5e5e68',
        },
        accent: {
          500: '#e34b4b',
          400: '#ff6b6b',
          soft: '#ff7676',
          DEFAULT: '#ff4f4f',
          deep: '#c62a2a',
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
