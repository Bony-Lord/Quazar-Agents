import skyUrl from "../../assets/nebula/mt-sky.webp";
import starsUrl from "../../assets/nebula/mt-stars.webp";
import bandsUrl from "../../assets/nebula/mt-bands.webp";

const vertex = `#version 300 es
out vec2 uv;
void main(){
  vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));
  uv=vec2(p.x,1.-p.y);
  gl_Position=vec4(p*2.-1.,0.,1.);
}`;

const fragment = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 outColor;
uniform vec2 size;
uniform vec2 eye;
uniform float time;
uniform float draft;
uniform float headroom;
uniform sampler2D clouds;
uniform sampler2D stars;
uniform sampler2D bands;

const float PI = 3.14159265;
const vec3 light = vec3(-.698, -.657, -.286);
float gaussian(float a) { return exp(-a*a); }
float saturate(float x) { return clamp(x,0.,1.); }

// The cloud belt and each field of stars repeat on different world-space
// grids. Motion is continuous across texture boundaries, even on ultrawide screens.
vec3 sky(vec2 p) {
  vec2 farGrid = vec2(1.5,1.)*max(700.,max(size.y,size.x*.69));
  vec2 dust = p/farGrid + vec2(.035,.045) + (eye*3.+vec2(1.9,-.35)*time)/farGrid;
  dust.y += .08-.19*draft;
  vec3 c = texture(clouds,dust).rgb * mix(.54,.72,draft);
  vec2 medium = (p+eye*10.+vec2(5.5,-.85)*time)/vec2(782.,579.);
  vec2 near = (p+eye*21.+vec2(13.5,-1.7)*time)/vec2(1270.,940.);
  float shimmer = sin(6.28318 * dot(medium,vec2(9.,14.))+time*1.6);
  c += texture(stars,medium).rgb*(.27+.11*shimmer);
  c += texture(stars,near+vec2(.39,.12)).rgb*(.43+.15*sin(time*.89+cos(near.y*31.4159265)*4.));
  return mix(c,vec3(dot(c,vec3(.22,.62,.16))),.14)+vec3(.009,.015,.022);
}

vec3 rings(vec2 q, float radius, vec3 base, float scale) {
  if(radius<1.135 || radius>2.42) return base;
  float t=radius-1.6;
  float detail=textureLod(bands,vec2(.17,radius*.691),0.).g;
  float fine=min(1.,scale/160.);
  float striation=.38+.39*detail+.11*sin(t*181.)+.07*sin(t*287.)+.06*fine*sin(t*509.);
  float weight=.17*gaussian((radius-1.3)*9.)+.85*gaussian((radius-1.57)*6.)+
    .77*gaussian((radius-1.76)*12.)+.61*gaussian((radius-1.992)*10.)+
    .51*gaussian((radius-2.147)*23.)+.3*gaussian((radius-2.258)*95.)+.11*gaussian((radius-2.35)*110.);
  float gap=(1.-.94*gaussian((radius-1.858)*55.))*(1.-.8*gaussian((radius-2.11)*90.))*(1.-.68*gaussian((radius-1.42)*110.));
  float shadow=1.-.92*gaussian((q.x-1.12)*1.62)*gaussian((q.y+.32)*4.5);
  float reflection=.78+.44*gaussian((radius-1.73)*8.)+.22*detail;
  vec3 ice=mix(vec3(.33,.51,.68),vec3(.82,.93,1.),saturate((1.-q.x)*.5));
  float glint=gaussian((radius-1.715)*54.)*gaussian((q.x+1.23+.16*sin(.7*time))*6.);
  return mix(base,ice*reflection*shadow+glint*vec3(.51,.67,.91),saturate((weight+.04)*striation*gap)) ;
}

// Project onto a sphere. Rotate geographic longitude, keeping the terminator,
// atmosphere and shadow from the inclined ring plane in world space.
vec3 systemColor(vec2 xy, float r, vec3 c) {
  vec2 q=mat2(.938,.346,-.346,.938)*xy;
  float axis=.305;
  float rr=length(q/vec2(1.,axis));
  float d=length(xy);
  float px=1./r;
  float edge=d-1.;
  float lit=saturate(dot(xy, light.xy)/max(d,.001));
  float rim=.035+lit*lit;
  vec3 haze=vec3(.24,.7,1.)*rim;
  c+=haze*(.41*gaussian(edge*39.)+.16*gaussian(edge*9.)+.08*gaussian(edge*3.1));
  if(q.y<0.) c=rings(q,rr,c,r);
  if(d<1.+px){
    float z=sqrt(max(0.,1.-d*d));
    vec3 n=vec3(xy,z);
    float latitude=asin(clamp(q.y*.95235-z*axis,-1.,1.));
    float lon=atan(q.x, z*.95235+q.y*axis);
    vec2 coord=vec2(.5+lon/(2.*PI)-time/43.+.004*sin(latitude*11.+time*.17),.5+latitude/PI);
    vec3 albedo=textureLod(bands,coord,max(0.,log2(170./r))).rgb;
    float incidence=dot(n,light);
    float sun=pow(max(0.,incidence),.62);
    float penumbra=.06*gaussian(incidence*8.);
    float ringShadow=1.-.38*gaussian((latitude-.058)*29.)-.14*gaussian((latitude-.112)*44.);
    float glow=pow(1.-z,3.)*(.065+1.48*rim);
    vec3 globe=vec3(.012,.023,.039)+albedo*((sun+penumbra)*ringShadow+.026)
      +vec3(.31,.76,1.)*glow;
    c=mix(c,globe,1.-smoothstep(-px,px,edge));
  }
  if(q.y>=0.) c=rings(q,rr,c,r);
  c+=vec3(.45,.87,1.)*rim*(.78*gaussian(edge*min(190.,r))+.33*gaussian(edge*49.));
  // Backlit edge and a small sunburst grazing the upper atmosphere.
  vec2 flare=xy-normalize(light.xy)*1.006;
  float glimmer=.8+.2*sin(time*.73);
  c+=vec3(.61,.85,1.)*glimmer*(.38*gaussian(length(flare)*6.)+
    gaussian(flare.y*205.)*gaussian(flare.x*3.6)*.52);
  return c;
}


// A second, much nearer limb. Its haze is lit from below, and its clouds move
// slowly across the foreground independently of the planet and stars.
vec3 horizon(vec2 p, vec3 base) {
  float width=min(size.x,1800.);
  float u=(p.x-size.x*.36)/width;
  float line=size.y*.898 + width*(.195*u*u-.028*u);
  float h=(p.y-line)/max(1.,min(width*.062,size.y*.088));
  if(h < -4.) return base;
  float source=u+.108+.022*sin(time*.076);
  float sun=gaussian(source*6.6);
  vec3 air=vec3(.18,.42,.64)+sun*vec3(.26,.26,.23);
  float veil=exp(min(0.,2.8*h));
  base+=air*(.34*veil+.1*gaussian(h*.72))*(.36+sun);
  float rim=exp(-abs(h)*27.);
  float core=gaussian(source*49.);
  vec3 gleam=vec3(.82,.94,1.)*core;
  if(h>0.){
    vec2 polar=vec2(u+.6+time*.0013,sqrt(h*.052));
    vec3 surface=textureLod(clouds,polar,0.).rgb;
    float reflected=.25+.55*sun;
    base=mix(base,vec3(.007,.013,.024)+(surface*reflected+.25*air)*exp(-h*4.),smoothstep(0.,.04,h));
  }
  return base+air*rim*(.33+.52*sun)+gleam*(.78*gaussian(h*8.)+.23*gaussian(h*1.67));
}

void main(){
  vec2 p=uv*size;
  vec3 c=sky(p);
  float narrow=1.-smoothstep(360.,670.,size.x);
  float compact=1.-smoothstep(460.,720.,size.y);
  float chatRadius=min(212.,min(size.x*(.154+narrow*.040),size.y*.194));
  float draftRadius=min(min(169.,max(0.,headroom-24.)*.37),min(size.x*.181,size.y*(.129-compact*.027)));
  float r=mix(chatRadius,draftRadius,draft);
  vec2 center=mix(vec2(size.x-r*1.29,size.y*.354),
                  vec2(size.x*(.594-.06*narrow),min(headroom*.5,size.y*(.222-.043*compact))),draft);
  center+=vec2(4.*sin(time*.137),6.*sin(time*.1))-eye*9.;
  vec2 xy=(p-center)/max(r,1.);
  float phase=time*.026+3.46;
  vec2 moon=vec2(cos(phase)*1.86,sin(phase)*.68);
  moon=mat2(.937,-.349,.349,.937)*moon;
  vec2 m=(xy-moon)/.102;
  float md=length(m);
  bool inFront = sin(phase)>0.;
  float opacity=mix(.63,1.-.4*compact,draft);
  if (r>12. && abs(xy.x)<2.54 && abs(xy.y)<1.86) {
    vec3 satellite=vec3(.02,.036,.055);
    if(md<1.08){
      vec3 mn=vec3(m,sqrt(max(0.,1.-md*md)));
      float moonSun=saturate(dot(mn,light));
      satellite+=vec3(.7,.82,.94)*moonSun*(.7+textureLod(bands,.23*mn.xy+.5,1.).r*.37);
      satellite+=vec3(.45,.62,.84)*moonSun*gaussian((md-1.)*16.);
    }
    float mask=1.-smoothstep(.93,1.05,md);
    if(!inFront)c=mix(c,satellite,mask);
    c=mix(c,systemColor(xy,r,c),opacity);
    if(inFront)c=mix(c,satellite,mask);
  }
  if(draft>.5) c=horizon(p,c);
  vec2 pointer=p-(eye+.5)*size;
  c+=vec3(.022,.058,.086)*gaussian(length(pointer)/176.)*min(1.,length(eye)*6.);
  // Avoid stepping in the charcoal and sky-blue gradients on 8-bit displays.
  float grain=fract(52.982*.999*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));
  outColor=vec4(c+(grain-.5)/255.,1.);
}`;

function compile(gl: WebGL2RenderingContext, type: number, source: string) {
  const shader = gl.createShader(type);
  if (!shader) throw Error("Nebula shader unavailable.");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const reason = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw Error(reason ?? "Nebula shader compilation failed.");
  }
  return shader;
}

async function decode(url: string) {
  const image = new Image();
  image.src = url;
  await image.decode();
  return image;
}

export async function makeSkyRenderer(canvas: HTMLCanvasElement, signal: AbortSignal) {
  const textures = await Promise.all([skyUrl, starsUrl, bandsUrl].map(decode));
  if (signal.aborted) return;
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: "low-power",
    failIfMajorPerformanceCaveat: true,
  });
  if (!gl) return;
  const program = gl.createProgram();
  if (!program) return;
  const allocated: WebGLTexture[] = [];
  const release = () => {
    for (const texture of allocated) gl.deleteTexture(texture);
    gl.useProgram(null);
    gl.deleteProgram(program);
    canvas.width = 1;
    canvas.height = 1;
  };
  signal.addEventListener("abort", release, { once: true });
  for (const [type, src] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = compile(gl, type, src);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS))
    throw Error(gl.getProgramInfoLog(program) ?? "Nebula link failed.");
  gl.useProgram(program);
  const uniform = (name: string) => gl.getUniformLocation(program, name);
  for (const [index, name] of ["clouds", "stars", "bands"].entries()) {
    const texture = gl.createTexture();
    if (!texture) throw Error("Nebula texture unavailable.");
    allocated.push(texture);
    gl.activeTexture(gl.TEXTURE0 + index);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, textures[index]!);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(
      gl.TEXTURE_2D,
      gl.TEXTURE_WRAP_T,
      name === "bands" ? gl.CLAMP_TO_EDGE : gl.REPEAT,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.uniform1i(uniform(name), index);
  }
  if (gl.getError() !== gl.NO_ERROR) throw Error("Nebula texture upload failed.");
  const clock = uniform("time"),
    size = uniform("size"),
    eye = uniform("eye"),
    draft = uniform("draft"),
    headroom = uniform("headroom");
  return (
    width: number,
    height: number,
    t: number,
    x: number,
    y: number,
    empty: boolean,
    available: number,
  ) => {
    const ratio = Math.min(
      window.devicePixelRatio || 1,
      1.5,
      Math.sqrt(1_600_000 / (width * height)),
      4096 / Math.max(width, height),
    );
    const w = Math.max(1, Math.round(width * ratio)),
      h = Math.max(1, Math.round(height * ratio));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      gl.viewport(0, 0, w, h);
    }
    gl.uniform2f(size, width, height);
    gl.uniform2f(eye, x, y);
    gl.uniform1f(clock, t);
    gl.uniform1f(draft, empty ? 1 : 0);
    gl.uniform1f(headroom, available);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
}
