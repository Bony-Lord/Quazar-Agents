import type { SkyFrame } from "./nebulaJourney.logic";
import skyUrl from "../../assets/nebula/qagents-sky.webp";
import starsUrl from "../../assets/nebula/qagents-stars.webp";
import bandsUrl from "../../assets/nebula/qagents-bands.webp";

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
uniform float density;
uniform float travel;
uniform int skyStyle;
uniform vec2 offset;
uniform int worldCount;
uniform vec4 bodies[4];
uniform vec4 axes[4];
uniform sampler2D clouds;
uniform sampler2D stars;
uniform sampler2D bands;

const float PI = 3.14159265;
const vec3 light = vec3(-.698, -.657, -.286);
float gaussian(float a) { return exp(-a*a); }
float saturate(float x) { return clamp(x,0.,1.); }

// Three periodic layers in world space. Transform UVs before sampling, without
// fract() discontinuities that would force coarse mip levels at tile edges.
vec3 sky(vec2 p) {
  vec2 farGrid = vec2(1.5,1.)*max(700.,max(size.y,size.x*.69));
  vec2 dust = (p+eye*3.+vec2(1.9,-.35)*time-vec2(0.,travel*.041))/farGrid;
  dust += offset + vec2(.035,.125-.19*draft);
  vec2 medium = (p+eye*10.+vec2(5.5,-.85)*time-vec2(0.,travel*.119))/vec2(782.,579.)+offset;
  vec2 closeGrid = (p+eye*21.+vec2(13.5,-1.7)*time-vec2(0.,travel*.225))/vec2(1270.,940.)-offset;
  vec3 tint = vec3(1.);
  if (skyStyle == 1) {
    dust = mat2(.88,.47,-.47,.88)*dust;
    tint = vec3(.73,1.14,.91);
  } else if (skyStyle == 2) {
    dust = vec2(-dust.x,dust.y+.42*dust.x);
    tint = vec3(1.48,.94,.71);
  } else if (skyStyle == 3) {
    dust = vec2(dust.y+.14*dust.x,-dust.x)*.83;
    tint = vec3(1.1,1.08,1.27);
  }
  vec3 c = texture(clouds,dust).rgb * tint * mix(.57,.72,draft);
  float shimmer = sin(6.28318 * dot(medium,vec2(9.,14.))+time*1.6);
  c += texture(stars,medium).rgb*(.27+.11*shimmer);
  c += texture(stars,closeGrid+vec2(.39,.12)).rgb*(.43+.15*sin(time*.89+cos(closeGrid.y*31.4159265)*4.));
  return mix(c,vec3(dot(c,vec3(.22,.62,.16))),.14)+vec3(.009,.015,.022);
}

// Filter the ring profile over the projected width of a pixel, including
// the foreshortening of the far edge. Conserve the energy of narrow bands.
float band(float x, float frequency, float footprint) {
  float blur = frequency * footprint;
  float weight = inversesqrt(1.+blur*blur/6.);
  return weight * gaussian(x*frequency*weight);
}
float ripple(float x, float frequency, float footprint) {
  return sin(x*frequency)*(1.-smoothstep(.68,3.,frequency*footprint));
}
vec3 rings(vec2 q, float radius, vec3 base, float px) {
  if(radius<1.09 || radius>2.46) return base;
  float t=radius-1.6;
  float dr=px*length(vec2(q.x,q.y/(.305*.305)))/radius;
  float detail=textureLod(bands,vec2(.17,(radius-1.09)*.70),max(0.,log2(360.*dr))).g;
  float striation=.38+.39*detail+.1*ripple(t,116.,dr)+.07*ripple(t,181.,dr)+.05*ripple(t,287.,dr);
  float weight=.17*band(radius-1.3,9.,dr)+.85*band(radius-1.57,6.,dr)+
    .77*band(radius-1.76,12.,dr)+.61*band(radius-1.992,10.,dr)+
    .51*band(radius-2.147,23.,dr)+.3*band(radius-2.258,95.,dr)+.11*band(radius-2.35,110.,dr);
  float gap=(1.-.94*band(radius-1.858,55.,dr))*(1.-.8*band(radius-2.11,90.,dr))*(1.-.68*band(radius-1.42,110.,dr));
  float shadow=1.-.92*gaussian((q.x-1.12)*1.62)*gaussian((q.y+.32)*4.5);
  float reflection=.78+.44*gaussian((radius-1.73)*8.)+.22*detail;
  vec3 ice=mix(vec3(.33,.51,.68),vec3(.82,.93,1.),saturate((1.-q.x)*.5));
  float glint=band(radius-1.715,54.,dr)*gaussian((q.x+1.23+.16*sin(.7*time))*6.);
  return mix(base,ice*reflection*shadow+glint*vec3(.51,.67,.91),saturate(weight*striation*gap));
}

vec3 atmosphere(float kind) {
  if (kind < .5) return vec3(.31,.76,1.);
  if (kind < 1.5) return vec3(.24,.91,.84);
  if (kind < 2.5) return vec3(1.,.61,.34);
  if (kind < 3.5) return vec3(.63,.82,1.);
  return vec3(.99,.88,.67);
}

// Use the same three mipmapped textures for distant oceans, mineral ridges,
// polar caps, and a basalt moon. Only sample a surface inside the sphere.
vec3 surfaceColor(vec2 coord, float kind, float lod) {
  vec3 belt=textureLod(bands,coord,lod).rgb;
  if (kind < .5) return belt;
  vec3 cloud=textureLod(clouds,coord*vec2(3.,1.5),lod+1.).rgb;
  float relief=cloud.b*2.7+.38*belt.g;
  if (kind < 1.5) {
    float ocean=smoothstep(.35,.76,relief);
    return mix(vec3(.035,.18,.27),vec3(.23,.77,.64),ocean)+cloud*.53;
  }
  if (kind < 2.5) {
    float veins=smoothstep(.27,.58,relief);
    return mix(vec3(.31,.092,.057),vec3(.95,.56,.27),veins)*(.71+.66*belt.r)+cloud*.22;
  }
  if (kind < 3.5) {
    float cap=smoothstep(.12,.34,abs(coord.y-.5)+.2*relief);
    return mix(belt*vec3(.63,.9,1.2),vec3(.75,.91,1.),cap)+cloud*.37;
  }
  return vec3(.43,.39,.33)*(.16+.48*relief);
}

// Project onto a sphere. Rotate geographic longitude, keeping the terminator,
// atmosphere and shadow from the inclined ring plane in world space.
vec3 systemColor(vec2 xy, vec2 q, vec3 c, float kind, float phase, float px) {
  vec3 tint=atmosphere(kind);
  float axis=.305;
  float rr=length(q/vec2(1.,axis));
  float d=length(xy);
  bool ringed=kind<.5;
  float edge=d-1.;
  float lit=saturate(dot(xy, light.xy)/max(d,.001));
  float rim=(kind>3.5 ? .22 : .035)+lit*lit;
  vec3 haze=tint*rim;
  c+=haze*(.41*gaussian(edge*39.)+.16*gaussian(edge*9.)+.08*gaussian(edge*3.1));
  if(ringed && q.y<0.) c=rings(q,rr,c,px);
  if(d<1.+px){
    float z=sqrt(max(0.,1.-d*d));
    vec3 n=vec3(xy,z);
    float latitude=asin(clamp(q.y*.95235-z*axis,-1.,1.));
    float lon=atan(q.x, z*.95235+q.y*axis);
    vec2 coord=vec2(.5+(lon+phase)/(2.*PI)-time/73.+.004*sin(latitude*11.+time*.17),.5+latitude/PI);
    vec3 albedo=surfaceColor(coord,kind,max(0.,log2(170.*px/max(.125,z))));
    float incidence=dot(n,light);
    float sun=pow(max(0.,incidence),.62);
    float penumbra=.06*gaussian(incidence*8.);
    float ringShadow=ringed ? 1.-.38*gaussian((latitude-.058)*29.)-.14*gaussian((latitude-.112)*44.) : 1.;
    float glow=pow(1.-z,3.)*(.065+1.48*rim);
    vec3 globe=vec3(.012,.023,.039)+albedo*((sun+penumbra)*ringShadow+.026)
      +tint*glow;
    c=mix(c,globe,1.-smoothstep(-px,px,edge));
  }
  if(ringed && q.y>=0.) c=rings(q,rr,c,px);
  c+=tint*rim*(.78*gaussian(edge*min(190.,1./px))+.33*gaussian(edge*49.));
  // Backlit edge and a small sunburst grazing the upper atmosphere.
  vec2 flare=xy-normalize(light.xy)*1.006;
  float glimmer=.8+.2*sin(time*.73);
  c+=mix(tint,vec3(1.),.36)*glimmer*(.38*gaussian(length(flare)*6.)+
    band(flare.y,174.,px)*gaussian(flare.x*3.6)*.52);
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

vec3 drawWorld(vec2 p, vec3 base, vec4 body, vec4 axis, float opacity) {
  float r=body.z;
  if (r<3.) return base;
  float kind=body.w;
  vec2 center=body.xy-eye*(7.+axis.w*4.)+
    vec2(3.*sin(time*.137+axis.z),4.*sin(time*.1+axis.z));
  vec2 xy=(p-center)/r;
  // Bound the expensive sphere and atmosphere lighting in screen space.
  if (abs(xy.x)>2.55 || abs(xy.y)>1.88) return base;
  mat2 rotate=mat2(axis.x,axis.y,-axis.y,axis.x);
  vec2 q=rotate*xy;
  float d=length(xy);
  if (kind>.5 && d>1.8 && axis.w<.5) return base;
  float px=1./max(1.,r*density);
  vec3 c=base;
  if (d<1.82 || kind<.5) {
    // Dim the planet behind text without letting the star field show
    // through its night side. Keep the gaps between rings transparent.
    float occlusion=1.-smoothstep(1.-px,1.+px,d);
    c=mix(c*(1.-occlusion),systemColor(xy,q,c,kind,axis.z,px),opacity);
  }
  if (axis.w>.5) {
    float phase=time*.026+axis.z;
    vec2 m=(q-vec2(cos(phase)*1.79,sin(phase)*.68))/.102;
    float md=length(m);
    if (md<1.35 && (sin(phase)>0. || d>1.)) {
      vec3 mn=vec3(m,sqrt(max(0.,1.-md*md)));
      float moonSun=saturate(dot(mn,light));
      vec3 satellite=vec3(.02,.036,.055)+vec3(.7,.82,.94)*moonSun*(.7+textureLod(bands,.23*mn.xy+.5,2.).r*.37);
      satellite+=vec3(.45,.62,.84)*moonSun*gaussian((md-1.)*16.);
      c=mix(c,satellite*opacity,1.-smoothstep(1.-px*10.,1.+px*10.,md));
    }
  }
  return c;
}
void main(){
  vec2 p=uv*size;
  vec3 c=sky(p);
  if (draft>.5) {
    float narrow=1.-smoothstep(360.,670.,size.x);
    float compact=1.-smoothstep(460.,720.,size.y);
    float r=min(min(169.,max(0.,headroom-24.)*.37),min(size.x*.181,size.y*(.129-compact*.027)));
    vec2 center=vec2(size.x*(.594-.06*narrow),min(headroom*.5,size.y*(.222-.043*compact)));
    if (r>12.) c=drawWorld(p,c,vec4(center,r,float(skyStyle)),vec4(.938,.346,3.46,1.),1.-.4*compact);
    c=horizon(p,c);
  } else {
    for(int i=0; i<4; i++) {
      if(i>=worldCount) break;
      c=drawWorld(p,c,bodies[i],axes[i],.67);
    }
  }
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
    headroom = uniform("headroom"),
    density = uniform("density"),
    travel = uniform("travel"),
    skyStyle = uniform("skyStyle"),
    offset = uniform("offset"),
    count = uniform("worldCount"),
    bodies = uniform("bodies[0]"),
    axes = uniform("axes[0]");
  const positions = new Float32Array(16);
  const tilts = new Float32Array(16);
  let previous: SkyFrame | undefined;
  return (
    width: number,
    height: number,
    t: number,
    x: number,
    y: number,
    empty: boolean,
    available: number,
    frame: SkyFrame,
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
    if (previous !== frame) {
      const { worlds, distance, map } = frame;
      if (previous?.map !== map) {
        gl.uniform1i(skyStyle, map.style);
        gl.uniform2f(offset, (map.seed & 65535) / 65536, (map.seed >>> 16) / 65536);
      }
      gl.uniform1f(travel, empty ? 0 : distance);
      gl.uniform1i(count, worlds.length);
      for (let i = 0; i < worlds.length; i++) {
        const world = worlds[i]!;
        const j = i * 4;
        positions[j] = world.x;
        positions[j + 1] = world.y;
        positions[j + 2] = world.radius;
        positions[j + 3] = world.kind;
        tilts[j] = Math.cos(world.tilt);
        tilts[j + 1] = Math.sin(world.tilt);
        tilts[j + 2] = world.phase;
        tilts[j + 3] = world.slot % 2 === 0 ? 1 : 0;
      }
      gl.uniform4fv(bodies, positions);
      gl.uniform4fv(axes, tilts);
      previous = frame;
    }
    gl.uniform1f(density, ratio);
    gl.uniform2f(size, width, height);
    gl.uniform2f(eye, x, y);
    gl.uniform1f(clock, t);
    gl.uniform1f(draft, empty ? 1 : 0);
    gl.uniform1f(headroom, available);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
}
