import { Component, ReactNode, ErrorInfo } from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

interface ErrorBoundaryProps {
  children: ReactNode;
  fallback?: ReactNode;
}

/**
 * ErrorBoundary that catches React render errors and displays a fallback
 * instead of a blank white screen. Used around the Review drawer so a
 * null-dereference in one order's form never kills the whole page.
 */
export class LyricErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error.message ?? 'An unexpected error occurred.',
    };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    console.error('[LyricErrorBoundary] caught error:', error, errorInfo.componentStack);
  }

  render(): ReactNode {
    if (this.state.hasError) {
      if (this.props.fallback) return this.props.fallback;
      return (
        <div className="flex flex-col items-center justify-center p-6 rounded-xl border border-rose-500/30 bg-rose-500/10">
          <div className="text-rose-400 text-xs font-semibold mb-1">
            Review drawer error — unable to render order details
          </div>
          <div className="text-[10px] text-rose-200/90 text-center max-w-xs">
            {this.state.errorMessage}
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default LyricErrorBoundary;
