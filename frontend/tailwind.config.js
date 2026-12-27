/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', '-apple-system', 'BlinkMacSystemFont', 'sans-serif'],
        mono: ['JetBrains Mono', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      colors: {
        void: '#030305',
        obsidian: '#06070A',
        surface: 'rgba(14, 15, 20, 0.72)',
        amber: {
          solar: '#F5A623',
        },
        flow: {
          bid: '#34D399',
          ask: '#F87171',
        },
      },
    },
  },
  plugins: [],
};
