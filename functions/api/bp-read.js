// 혈압 사진 읽기: 사진 1장을 Claude에 보내 최고·최저·맥박·측정 날짜/시각을 JSON으로 돌려준다.
// 사진은 저장하지 않는다(메모리에서만 쓰고 버림). 키는 Pages 환경변수 ANTHROPIC_API_KEY 에서만 읽는다.

const MODEL = "claude-haiku-5-5";   // ← 모델 이름은 여기 한 곳만 바꾸면 된다
const MAX_B64 = 1_500_000;          // 이미지(base64) 글자 수 상한 ≈ 1.1MB
const ALLOWED = [
  /^https:\/\/weight-note\.pages\.dev$/,
  /^http:\/\/localhost(:\d+)?$/,
  /^http:\/\/127\.0\.0\.1(:\d+)?$/,
];
const TYPES = ["image/jpeg", "image/png", "image/webp"];

const PROMPT = `이 사진은 혈압계 화면 또는 혈압 측정 영수증이다. 보이는 숫자만 읽어 아래 JSON 한 개만 출력해라. 설명·코드블록 금지.
{"s":최고(수축기) 정수,"d":최저(이완기) 정수,"p":맥박 정수,"date":"YYYY-MM-DD","time":"HH:MM"}
- 읽을 수 없거나 확신이 없는 항목은 null.
- date, time은 영수증/화면에 날짜·시각이 찍혀 있을 때만 적고, 없으면 null. 24시간제로 변환. 추측 금지.
- 혈압 사진이 아니면 모든 값을 null.`;

function cors(origin) {
  return { "Access-Control-Allow-Origin": origin, "Vary": "Origin" };
}
function reply(obj, status, origin) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...(origin ? cors(origin) : {}) },
  });
}
const int = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : null);

export async function onRequest({ request, env }) {
  const origin = request.headers.get("Origin") || "";
  if (!ALLOWED.some((re) => re.test(origin))) return reply({ ok: false, error: "forbidden" }, 403, null);
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: { ...cors(origin), "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400" } });
  }
  if (request.method !== "POST") return reply({ ok: false, error: "method" }, 405, origin);
  if (!env.ANTHROPIC_API_KEY) return reply({ ok: false, error: "no-key" }, 503, origin);

  const len = +request.headers.get("Content-Length") || 0;
  if (len > MAX_B64 + 1000) return reply({ ok: false, error: "too-big" }, 413, origin);

  let body;
  try { body = await request.json(); } catch { return reply({ ok: false, error: "bad-request" }, 400, origin); }
  const img = body && body.image, type = body && body.type;
  if (typeof img !== "string" || !TYPES.includes(type) || !/^[A-Za-z0-9+/=]+$/.test(img)) return reply({ ok: false, error: "bad-request" }, 400, origin);
  if (img.length > MAX_B64) return reply({ ok: false, error: "too-big" }, 413, origin);

  let res;
  try {
    res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 200,
        messages: [{ role: "user", content: [
          { type: "image", source: { type: "base64", media_type: type, data: img } },
          { type: "text", text: PROMPT },
        ] }],
      }),
    });
  } catch { return reply({ ok: false, error: "upstream" }, 502, origin); }
  if (!res.ok) return reply({ ok: false, error: "upstream" }, 502, origin);

  let parsed = null;
  try {
    const j = await res.json();
    const txt = (j.content || []).filter((c) => c.type === "text").map((c) => c.text).join("");
    const m = txt.match(/\{[\s\S]*\}/);
    parsed = m ? JSON.parse(m[0]) : null;
  } catch { parsed = null; }
  if (!parsed) return reply({ ok: false, error: "unreadable" }, 200, origin);

  const out = {
    s: int(parsed.s, 70, 250), d: int(parsed.d, 40, 150), p: int(parsed.p, 30, 220),
    date: /^\d{4}-\d\d-\d\d$/.test(parsed.date) ? parsed.date : null,
    time: /^([01]\d|2[0-3]):[0-5]\d$/.test(parsed.time) ? parsed.time : null,
  };
  if (out.s == null && out.d == null && out.p == null) return reply({ ok: false, error: "unreadable" }, 200, origin);
  return reply({ ok: true, ...out }, 200, origin);
}
