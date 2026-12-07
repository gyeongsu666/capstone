import { useEffect, useState } from 'react';

/** 입력이 멈춘 뒤(기본 300ms) 값 반영 */
export function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(id);
  }, [value, ms]);
  return v;
}
