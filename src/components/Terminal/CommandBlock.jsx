import { useState } from 'react';
import Ansi from 'ansi-to-react';
import { HiSparkles } from 'react-icons/hi';
import './CommandBlock.css';

// Browser demo build: every command runs in the in-browser simulator.
const IS_DEMO = import.meta.env.MODE === 'demo';

/**
 * CommandBlock - Displays a single command with its output
 */
export default function CommandBlock({
  id,
  command,
  stdout,
  stderr,
  exitCode,
  timestamp,
  isRunning,
  generatedByAi,
  onRerun,
  onCopy,
  onKill,
  onExplain,
  suggestion,
  onApplyFix,
}) {
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [showExplanation, setShowExplanation] = useState(false);

  const hasOutput = stdout || stderr;
  const hasError = exitCode !== null && exitCode !== 0;

  const formatTimestamp = (ts) => {
    if (!ts) return '';
    const date = new Date(ts);
    return date.toLocaleTimeString();
  };

  const handleCopy = () => {
    navigator.clipboard.writeText(command);
    onCopy?.();
  };

  const handleCopyOutput = () => {
    const output = stdout || stderr || '';
    navigator.clipboard.writeText(output);
  };

  return (
    <div className={`command-block ${hasError ? 'error' : ''} ${isRunning ? 'running' : ''}`}>
      {/* Command Header */}
      <div className="command-header">
        <div className="command-info">
          <span className="prompt">❯</span>
          <span className="command-text">{command}</span>
          {generatedByAi && <span className="ai-badge">AI</span>}
          {IS_DEMO && <span className="sim-badge" title="Simulated in your browser; nothing runs on a real machine">simulated</span>}
        </div>
        <div className="command-actions">
          <span className="timestamp">{formatTimestamp(timestamp)}</span>
          {isRunning ? (
            <button className="action-btn kill" onClick={() => onKill?.(id)} title="Kill">
              ■
            </button>
          ) : (
            <>
              <button className="action-btn" onClick={handleCopy} title="Copy command">
                📋
              </button>
              <button className="action-btn" onClick={() => onRerun?.(command)} title="Re-run">
                ↻
              </button>
              <button className="action-btn" onClick={() => onExplain?.(command)} title="Explain">
                ?
              </button>
              {hasOutput && (
                <button
                  className="action-btn"
                  onClick={() => setIsCollapsed(!isCollapsed)}
                  title={isCollapsed ? 'Expand' : 'Collapse'}
                >
                  {isCollapsed ? '▼' : '▲'}
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Output Area */}
      {!isCollapsed && hasOutput && (
        <div className="command-output">
          {stdout && (
            <pre className="stdout">
              <Ansi>{stdout}</Ansi>
            </pre>
          )}
          {stderr && (
            <pre className="stderr">
              <Ansi>{stderr}</Ansi>
            </pre>
          )}
          <div className="output-actions">
            <button 
              className="output-action-btn" 
              onClick={() => {
                const output = stdout || stderr || '';
                onExplain?.(command, output);
              }} 
              title="Explain Output"
            >
              <HiSparkles />
            </button>
            <button className="output-action-btn" onClick={handleCopyOutput} title="Copy output">
              📋
            </button>
          </div>
        </div>
      )}

      {/* Exit Code */}
      {exitCode !== null && !isRunning && (
        <div className={`exit-code ${hasError ? 'error' : 'success'}`}>
          Exit: {exitCode}
        </div>
      )}

      {/* Running Indicator */}
      {isRunning && (
        <div className="running-indicator">
          <span className="spinner"></span>
          Running...
        </div>
      )}

      {/* Error Suggestion - Tutor Style */}
      {suggestion && hasError && (
        <div className="ai-error-suggestion">
          <div className="ai-analysis-header">
            <span className="ai-analysis-icon">✨</span>
            <span className="ai-analysis-title">AI Analysis</span>
          </div>
          <p className="ai-explanation">{suggestion.explanation || 'The command encountered an error.'}</p>
          {(suggestion.fix || (suggestion.fixes && suggestion.fixes.length > 0)) && (
            <div className="ai-fix-container">
              <code className="ai-fix-command">
                {suggestion.fix || suggestion.fixes[0]}
              </code>
              <button
                className="ai-run-fix-btn"
                onClick={() => onApplyFix?.(suggestion.fix || suggestion.fixes[0])}
                title="Run this fix"
              >
                ▶
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}


