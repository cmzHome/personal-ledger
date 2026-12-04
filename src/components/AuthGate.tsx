import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { allowLegacySession, ApiError, AuthContext, parseAuthSession, request, type AuthUser } from '../lib/api';
import { Button } from './ui/button';

type AuthState =
  | { kind: 'loading'; message: string }
  | { kind: 'login'; error: string; submitting: boolean }
  | { kind: 'error'; message: string; retry: 'session' | 'logout' }
  | { kind: 'authenticated'; user: AuthUser; identity: number }
  | { kind: 'legacy'; identity: number };

function serviceError(failure: unknown): string {
  return `身份服务暂时不可用：${failure instanceof Error ? failure.message : '请求失败，请重试'}`;
}

export function AuthGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ kind: 'loading', message: '正在验证登录状态…' });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const generation = useRef(0);
  const pending = useRef(false);

  async function checkSession() {
    const current = ++generation.current;
    pending.current = true;
    try {
      const user = parseAuthSession(await request<unknown>('/api/auth/session'));
      if (current !== generation.current) return;
      setState(user ? { kind: 'authenticated', user, identity: current } : { kind: 'login', error: '', submitting: false });
    } catch (failure) {
      if (current !== generation.current) return;
      if (allowLegacySession(failure, window.location.hostname)) {
        setState({ kind: 'legacy', identity: current });
      } else if (failure instanceof ApiError && failure.status === 401) {
        setState({ kind: 'login', error: '请登录后访问账本', submitting: false });
      } else {
        setState({ kind: 'error', message: serviceError(failure), retry: 'session' });
      }
    } finally {
      if (current === generation.current) pending.current = false;
    }
  }

  useEffect(() => {
    const unauthorized = () => {
      generation.current += 1;
      pending.current = false;
      setPassword('');
      setState({ kind: 'login', error: '登录已失效，请重新登录', submitting: false });
    };
    window.addEventListener('ledger:unauthorized', unauthorized);
    void checkSession();
    return () => {
      generation.current += 1;
      window.removeEventListener('ledger:unauthorized', unauthorized);
    };
  }, []);

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const current = ++generation.current;
    pending.current = true;
    setState({ kind: 'login', error: '', submitting: true });
    const credentials = { email: email.trim(), password };
    setPassword('');
    try {
      const user = parseAuthSession(await request<unknown>('/api/auth/login', 'POST', credentials));
      if (!user) throw new ApiError(502, '登录响应缺少用户信息');
      if (current !== generation.current) return;
      setState({ kind: 'authenticated', user, identity: current });
    } catch (failure) {
      if (current !== generation.current) return;
      const error = failure instanceof ApiError && failure.status === 401 ? '邮箱或密码错误，请重试' : serviceError(failure);
      setState({ kind: 'login', error, submitting: false });
    } finally {
      if (current === generation.current) pending.current = false;
    }
  }

  async function signOut() {
    if (pending.current) return;
    const current = ++generation.current;
    pending.current = true;
    setPassword('');
    setState({ kind: 'loading', message: '正在退出登录…' });
    try {
      const result = await request<{ ok: boolean }>('/api/auth/logout', 'POST');
      if (result?.ok !== true) throw new ApiError(502, '退出登录响应无效');
      if (current !== generation.current) return;
      setState({ kind: 'login', error: '', submitting: false });
    } catch (failure) {
      if (current !== generation.current) return;
      setState({ kind: 'error', message: `退出登录未确认。${serviceError(failure)}`, retry: 'logout' });
    } finally {
      if (current === generation.current) pending.current = false;
    }
  }

  if (state.kind === 'authenticated' || state.kind === 'legacy') {
    const user = state.kind === 'authenticated' ? state.user : null;
    return <AuthContext.Provider key={`${user?.id ?? 'legacy'}:${state.identity}`} value={{ user, legacy: state.kind === 'legacy', signOut }}>{children}</AuthContext.Provider>;
  }

  return <main className="auth-screen">
    <section className="auth-card panel" aria-labelledby="auth-title">
      <h1 id="auth-title">小账 · Ledger</h1>
      {state.kind === 'loading' && <p role="status">{state.message}</p>}
      {state.kind === 'error' && <>
        <p role="alert" className="error-note">{state.message}</p>
        <Button onClick={() => {
          if (state.retry === 'logout') void signOut();
          else {
            setState({ kind: 'loading', message: '正在验证登录状态…' });
            void checkSession();
          }
        }}>{state.retry === 'logout' ? '重试退出登录' : '重试连接'}</Button>
      </>}
      {state.kind === 'login' && <>
        <p>登录后查看和管理你的账本</p>
        <form className="form-stack" onSubmit={login} aria-busy={state.submitting}>
          <label htmlFor="auth-email">邮箱<input id="auth-email" name="email" type="email" autoComplete="username" required value={email} onChange={event => setEmail(event.target.value)} disabled={state.submitting} /></label>
          <label htmlFor="auth-password">密码<input id="auth-password" name="password" type="password" autoComplete="current-password" required value={password} onChange={event => setPassword(event.target.value)} disabled={state.submitting} /></label>
          {state.error && <p role="alert" className="error-note">{state.error}</p>}
          <Button type="submit" disabled={state.submitting}>{state.submitting ? '正在登录…' : '登录'}</Button>
        </form>
      </>}
    </section>
  </main>;
}
