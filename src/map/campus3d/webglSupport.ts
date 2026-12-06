/**
 * 3D 지도를 그래픽 장치(GPU)로 그릴 수 있는지 확인한다.
 *
 * 하드웨어 가속이 꺼진 브라우저·원격 데스크톱·가상머신에서는 WebGL이 CPU로 그리는
 * 소프트웨어 렌더러(SwiftShader, llvmpipe 등)로 동작한다. 이때 3D 캠퍼스 지도는
 * 화면이 수십 초씩 멈추므로 다른 지도로 바꿔 보여 준다.
 */
export type WebGLSupport = 'hardware' | 'software' | 'none';

const SOFTWARE_RENDERER = /swiftshader|llvmpipe|softpipe|software|basic render|mesa offscreen/i;

let cached: WebGLSupport | null = null;

function release(gl: WebGLRenderingContext | WebGL2RenderingContext | null) {
  gl?.getExtension('WEBGL_lose_context')?.loseContext();
}

function detect(): WebGLSupport {
  if (typeof document === 'undefined') return 'hardware';
  const canvas = document.createElement('canvas');
  const getGl = (opts?: WebGLContextAttributes) =>
    (canvas.getContext('webgl2', opts) ?? canvas.getContext('webgl', opts)) as
      WebGLRenderingContext | WebGL2RenderingContext | null;

  let gl: WebGLRenderingContext | WebGL2RenderingContext | null = null;
  try {
    // 브라우저가 "크게 느릴 것"으로 판단하면(소프트웨어 렌더링) 이 옵션에서 null을 준다
    gl = getGl({ failIfMajorPerformanceCaveat: true });
    if (!gl) {
      const fallback = document.createElement('canvas');
      const any = fallback.getContext('webgl2') ?? fallback.getContext('webgl');
      release(any as WebGLRenderingContext | null);
      return any ? 'software' : 'none';
    }
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';
    return SOFTWARE_RENDERER.test(renderer) ? 'software' : 'hardware';
  } catch {
    return 'none';
  } finally {
    release(gl);
  }
}

/** 한 번만 검사하고 결과를 기억한다(지도마다 WebGL 문맥을 새로 만들지 않게). */
export function getWebGLSupport(): WebGLSupport {
  if (cached === null) cached = detect();
  return cached;
}

const FORCE_3D_KEY = 'left_force_campus3d';

/** 사용자가 "그래도 3D로 보기"를 고른 경우(이 탭에서만 유지) */
export function isForce3D(): boolean {
  try {
    return sessionStorage.getItem(FORCE_3D_KEY) === '1';
  } catch {
    return false;
  }
}

export function setForce3D(): void {
  try {
    sessionStorage.setItem(FORCE_3D_KEY, '1');
  } catch {
    // ignore
  }
}
