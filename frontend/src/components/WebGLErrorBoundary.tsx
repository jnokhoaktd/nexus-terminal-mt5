import React from 'react';

interface Props {
  children: React.ReactNode;
  title?: string;
}

interface State {
  hasError: boolean;
}

export class WebGLErrorBoundary extends React.Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(): void {
    // Gracefully fall back without spamming console
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="w-full h-full flex flex-col items-center justify-center bg-[#040507]/80 text-center p-8 rounded-2xl border border-white/[0.08]">
          <div className="w-12 h-12 rounded-full border border-white/15 flex items-center justify-center mb-4">
            <span className="w-2.5 h-2.5 rounded-full bg-[#F5A623]" />
          </div>
          <p className="text-sm font-medium text-[#F4F4F6] tracking-wide">
            {this.props.title ?? '3D Spatial Viewport Unavailable'}
          </p>
          <p className="text-xs text-[#71717A] mt-2 max-w-sm">
            WebGL acceleration is disabled in this environment. Live 2D Canvas views and orderflow
            telemetry remain fully operational.
          </p>
        </div>
      );
    }
    return this.props.children;
  }
}
