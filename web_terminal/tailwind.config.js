/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        void: '#040507',
        obsidian: {
          900: '#07080b',
          800: '#0b0d11',
          700: '#111419',
          600: '#181c23',
          500: '#232831',
        },
        bull: '#2ee6a6',
        bear: '#ff4d6d',
        haze: '#8a93a6',
        ion: '#9fb4ff',
        amber: '#f5c46b',
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'monospace'],
      },
      boxShadow: {
        glass: '0 0 0 1px rgba(255,255,255,0.06), 0 20px 60px -20px rgba(0,0,0,0.8), inset 0 1px 0 rgba(255,255,255,0.05)',
      },
    },
  },
  plugins: [],
};
