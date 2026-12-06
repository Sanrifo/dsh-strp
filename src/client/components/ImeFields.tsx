import React, { useEffect, useRef, useState } from 'react';

interface BaseImeProps {
  value: string;
  onCommit: (next: string) => void;
  debounceMs?: number;
}

export type ImeInputProps = BaseImeProps &
  Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'onBlur'>;

export type ImeTextareaProps = BaseImeProps &
  Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange' | 'onBlur'>;

/**
 * IME-safe controlled input:
 * - Keeps synchronous local state while typing so CJK Pinyin composition is never interrupted
 *   by in-flight async API responses.
 * - Never triggers `onCommit` during an active IME composition (`compositionstart` -> `compositionend`).
 * - Commits via debounce after typing pauses and immediately on `blur`.
 */
export const ImeInput: React.FC<ImeInputProps> = ({
  value,
  onCommit,
  debounceMs = 350,
  ...rest
}) => {
  const [draft, setDraft] = useState(value);
  const composingRef = useRef(false);
  const focusedRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const lastCommittedRef = useRef(value);
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;

  useEffect(() => {
    if (!focusedRef.current && !composingRef.current) {
      setDraft(value);
      lastCommittedRef.current = value;
    }
  }, [value]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const flush = (nextVal: string) => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (nextVal !== lastCommittedRef.current) {
      lastCommittedRef.current = nextVal;
      onCommitRef.current(nextVal);
    }
  };

  const scheduleCommit = (nextVal: string) => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => flush(nextVal), debounceMs);
  };

  return (
    <input
      {...rest}
      value={draft}
      onFocus={(e) => {
        focusedRef.current = true;
        rest.onFocus?.(e);
      }}
      onCompositionStart={() => {
        composingRef.current = true;
      }}
      onCompositionEnd={(e) => {
        composingRef.current = false;
        const val = e.currentTarget.value;
        setDraft(val);
        scheduleCommit(val);
      }}
      onChange={(e) => {
        const val = e.target.value;
        setDraft(val);
        if (!composingRef.current) {
          scheduleCommit(val);
        }
      }}
      onBlur={(e) => {
        focusedRef.current = false;
        composingRef.current = false;
        flush(e.currentTarget.value);
      }}
    />
  );
};

export const ImeTextarea: React.FC<ImeTextareaProps> = ({
  value,
  onCommit,
  debounceMs = 400,
  ...rest
}) => {
  const [draft, setDraft] = useState(value);
  const composingRef = useRef(false);
  const focusedRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const lastCommittedRef = useRef(value);
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;

  useEffect(() => {
    if (!focusedRef.current && !composingRef.current) {
      setDraft(value);
      lastCommittedRef.current = value;
    }
  }, [value]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const flush = (nextVal: string) => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (nextVal !== lastCommittedRef.current) {
      lastCommittedRef.current = nextVal;
      onCommitRef.current(nextVal);
    }
  };

  const scheduleCommit = (nextVal: string) => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => flush(nextVal), debounceMs);
  };

  return (
    <textarea
      {...rest}
      value={draft}
      onFocus={(e) => {
        focusedRef.current = true;
        rest.onFocus?.(e);
      }}
      onCompositionStart={() => {
        composingRef.current = true;
      }}
      onCompositionEnd={(e) => {
        composingRef.current = false;
        const val = e.currentTarget.value;
        setDraft(val);
        scheduleCommit(val);
      }}
      onChange={(e) => {
        const val = e.target.value;
        setDraft(val);
        if (!composingRef.current) {
          scheduleCommit(val);
        }
      }}
      onBlur={(e) => {
        focusedRef.current = false;
        composingRef.current = false;
        flush(e.currentTarget.value);
      }}
    />
  );
};
