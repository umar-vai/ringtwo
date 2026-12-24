import * as THREE from 'three';
import {SVGLoader} from 'three/addons/loaders/SVGLoader.js';
import {EffectComposer} from 'three/addons/postprocessing/EffectComposer.js';
import {RenderPass} from 'three/addons/postprocessing/RenderPass.js';
import {UnrealBloomPass} from 'three/addons/postprocessing/UnrealBloomPass.js';
import {OutputPass} from 'three/addons/postprocessing/OutputPass.js';
import {toCreasedNormals} from 'three/addons/utils/BufferGeometryUtils.js';

// Length of the story, and the moment the ring lands.
export const D=7.6;const T=4.35;
// The 14 shapes of the real Ring Hut mark. 8 is the ring; 10 and 11 are the two dots.
const PATHS=["M 28.804 24.703 C 30.714 24.808 32.519 24.968 34.140 25.906 C 36.984 27.554 38.136 30.769 37.078 34.195 C 36.445 36.25 35.230 37.890 33.449 39.089 C 33.101 39.324 32.746 39.546 32.406 39.769 C 32.488 40.511 33.054 40.859 33.402 41.332 C 35.503 44.167 37.269 47.253 39.734 49.824 C 42.640 52.851 46.113 54.664 50.312 54.972 C 50.718 55 50.718 55 51.328 55.511 C 50.269 56.367 49.027 56.621 47.804 56.812 C 41.496 57.785 36.972 54.906 33.5 49.917 C 31.441 46.953 29.636 43.820 27.789 40.722 C 27.644 40.484 27.457 40.246 27.542 39.929 C 31.445 38.523 33.023 32.406 32.093 29.371 C 31.515 27.496 30.414 26.179 28.480 25.625 C 28.050 25.5 27.472 25.574 27.179 25.003 C 27.652 24.511 28.214 24.769 28.804 24.703 Z", "M 20.359 47.582 C 19.691 47.550 19.375 47.312 19.882 46.816 C 20.734 45.984 20.839 44.960 20.839 43.863 C 20.828 39.460 20.835 35.062 20.835 30.660 C 20.835 27.472 20.835 27.472 19.585 25.019 C 19.781 24.589 20.179 24.699 20.511 24.699 C 21.929 24.683 23.351 24.734 24.769 24.675 C 25.683 24.640 25.910 25.023 25.906 25.878 C 25.875 31.027 25.890 36.179 25.890 41.332 C 25.890 43.046 25.859 44.765 25.902 46.484 C 25.921 47.300 25.687 47.640 24.820 47.601 C 23.367 47.539 21.910 47.585 20.359 47.582 Z", "M 56.316 34 C 55.851 33.269 55.093 32.996 54.410 32.488 C 57.746 31.402 62.328 33.269 61.996 37.101 C 61.75 39.941 61.894 42.828 61.964 45.691 C 62.039 48.820 62.734 51.781 64.707 54.316 C 65.472 55.300 66.378 56.058 67.636 56.316 C 67.878 56.367 68.105 56.460 68.207 56.710 C 68.113 57.078 67.835 57.015 67.601 56.996 C 61.468 56.433 57.339 51.882 57.332 45.687 C 57.332 43.003 57.316 40.316 57.332 37.632 C 57.339 36.343 57.011 35.160 56.316 34 Z", "M 42.671 34.191 C 43.601 34.960 44.644 35.289 45.746 35.519 C 44.5 39.417 45.328 43.359 45.082 47.246 C 45.070 47.425 45.054 47.601 45.027 47.777 C 45.015 47.843 44.960 47.898 44.855 48.078 C 43.156 47.695 41.382 47.496 39.617 47.554 C 40.925 42.769 40.031 38.011 40.296 33.312 C 40.316 32.968 40.199 32.585 40.648 32.214 C 41.472 32.644 41.851 33.613 42.671 34.191 Z", "M 48.199 41.710 C 48.128 39.585 48.503 37.523 47.355 35.496 C 49.757 35.289 51.222 33.804 52.496 32.160 C 53.136 32.570 52.960 33.042 52.964 33.441 C 52.976 36.484 52.972 39.527 52.972 42.570 C 52.976 44.199 52.800 45.855 53.949 47.410 C 52.507 47.726 51.296 47.531 50.117 47.757 C 48.207 48.117 48.195 48.046 48.199 46.003 C 48.199 44.609 48.199 43.214 48.199 41.710 Z", "M 77.144 32.937 C 80.074 34.683 81.136 37.363 80.882 40.527 C 80.648 43.433 79.335 45.789 76.468 46.945 C 75.589 47.300 74.679 47.531 73.542 47.429 C 76.957 42.355 76.992 37.371 73.636 32.304 C 74.949 31.972 76.007 32.472 77.144 32.937 Z", "M 69.656 47.062 C 65.640 45.585 64.25 41.359 65.277 37.324 C 66.109 34.054 69.265 31.792 72.164 32.328 C 68.921 37.312 68.902 42.312 72.210 47.335 C 71.265 47.566 70.503 47.300 69.656 47.062 Z", "M 76.378 55.949 C 73.343 56.945 71.511 57.191 70.593 56.636 C 72.687 55.878 74.984 55.859 76.781 54.281 C 75.812 53.531 74.75 53.593 73.777 53.402 C 71.796 53.015 69.789 52.738 67.964 51.781 C 65.867 50.679 65.671 48.449 67.589 46.882 C 69.902 49.601 73.312 49.261 76.343 50.023 C 77.167 50.230 78.003 50.406 78.800 50.687 C 80.488 51.285 80.812 52.820 79.582 54.148 C 78.722 55.074 77.562 55.449 76.378 55.949 Z", "M 42.933 30.367 C 42.660 28.210 42.914 27.718 45.371 25.605 C 44.472 25.203 43.792 25.332 43.132 26.101 C 41.433 28.085 41.921 31.304 44.210 32.886 C 44.449 33.054 44.820 33.082 44.902 33.468 C 43.277 33.285 41.828 31.675 41.585 29.675 C 41.339 27.625 41.816 25.828 43.687 24.656 C 43.882 24.535 44.066 24.406 44.050 24.179 C 43.984 23.136 44.683 23.152 45.394 23.156 C 46.210 23.156 47.027 23.152 47.843 23.148 C 48.609 23.148 49.402 23.093 49.367 24.242 C 49.355 24.542 49.664 24.593 49.871 24.730 C 52.140 26.226 52.582 30.074 50.707 32.039 C 50.617 32.132 50.488 32.187 50.261 32.242 C 51.449 30.042 51.734 27.925 50.039 25.867 C 49.382 25.074 48.625 25.5 47.800 25.562 C 49.625 26.523 50.859 27.859 50.5 30.023 C 50.300 31.199 49.718 32.238 48.410 32.656 C 49.164 31.855 49.828 31.019 49.886 29.863 C 49.949 28.648 49.5 27.691 48.531 26.996 C 47.281 26.089 45.246 26.332 44.25 27.480 C 42.851 29.089 43.156 30.519 45.339 32.945 C 44.101 32.570 43.292 31.753 42.933 30.367 Z", "M 36.562 61.386 C 37.613 61.238 37.675 61.062 37.191 59.648 C 37.691 59.402 38.187 59.468 38.769 59.605 C 38.347 60.976 38.335 62.324 38.699 63.710 C 38.242 64.011 37.769 63.847 37.25 63.812 C 37.183 63.175 37.914 62.523 37.175 62.039 C 36.917 61.867 36.511 61.867 36.285 62.132 C 35.867 62.621 36.183 63.128 36.402 63.679 C 35.855 63.992 35.339 63.929 34.800 63.734 C 35.269 62.359 35.343 61.035 34.765 59.644 C 35.277 59.359 35.800 59.515 36.359 59.566 C 36.308 60.242 35.703 60.875 36.562 61.386 Z", "M 70.781 62.828 C 70.449 62.359 69.679 62.121 69.957 61.511 C 70.261 60.839 70.835 60.160 71.515 59.976 C 72.359 59.75 72.656 60.765 73.195 61.234 C 73.585 61.574 73.378 61.941 73.097 62.257 C 72.906 62.472 72.671 62.648 72.515 62.882 C 71.945 63.714 71.394 63.601 70.781 62.828 Z", "M 74.257 62.097 C 73.832 60.843 74.937 60.546 75.511 60.003 C 76.039 59.507 76.375 60.234 76.691 60.539 C 77.753 61.546 77.410 62.925 76.023 63.402 C 75.695 63.515 75.476 63.367 75.269 63.156 C 74.949 62.824 74.628 62.488 74.257 62.097 Z", "M 47.351 62.851 C 47.167 61.726 47.585 60.621 46.843 59.632 C 47.429 59.406 47.937 59.464 48.554 59.582 C 47.964 60.484 47.984 61.414 48.183 62.359 C 48.300 62.902 48.613 63.304 49.203 63.230 C 49.765 63.160 50.062 62.730 50.050 62.167 C 50.035 61.332 50.281 60.457 49.667 59.664 C 50.144 59.386 50.566 59.457 51.097 59.609 C 50.562 60.359 50.617 61.171 50.636 61.976 C 50.656 62.828 50.476 63.539 49.523 63.789 C 48.597 64.031 47.843 63.863 47.351 62.851 Z", "M 61.550 63.875 C 61.160 63.851 60.828 63.945 60.484 63.664 C 61.136 62.562 61.019 61.375 60.843 60.242 C 60.261 59.996 60.078 60.585 59.617 60.570 C 59.394 59.902 59.531 59.515 60.273 59.5 C 60.945 59.488 61.617 59.5 62.292 59.496 C 63.042 59.496 63.113 59.960 63.089 60.539 C 62.582 60.671 62.406 60.039 61.824 60.269 C 61.718 61.230 61.507 62.289 61.937 63.277 C 62.156 63.781 62.015 63.820 61.550 63.875 Z"];
// How the metal runs through each letter: centre line, start second, end second.
// One continuous stream: ring > i > (R leg > R bowl > R stem) and (n > g tail > g bowl).
const FLOW={
 3:['M42.6 48L42.6 32',3.72,4.2],4:['M50.6 48L50.6 32',3.72,4.2],
 0:['M52.5 55.8C38 57 34 48 28.8 40.4C31.5 38.8 34 36.5 34.8 32C35.4 28 33 25 26.5 25',4.4,5.3],
 1:['M22.8 24.6L22.8 47.7',5.15,5.55],
 2:['M53.5 32.3C59.5 32 59.8 35 59.7 38L59.7 45C60 51 63 56 69 57',4.4,5],
 7:['M69.5 57.2C79 55.8 83 53.4 76.5 52.2C71 51.5 64 51.5 68 45.8',4.92,5.35],
 6:['M71.8 47.4C65.5 45 65.5 35 71.8 32.2',5.25,5.65],5:['M74 47.4C80.5 45 80.5 35 74 32.2',5.25,5.65],
 9:['M36.8 64L36.8 59.4',5.3,5.65],12:['M49 64L49 59.4',5.4,5.75],13:['M61.3 64L61.3 59.4',5.5,5.85]};
const DOTS=[10,11],DC={10:[71.7,61.7],11:[75.8,61.7]},RC=[46.7,28.4];
const X=x=>x-50,Y=y=>43-y;

const cl=x=>x<0?0:x>1?1:x,p=(t,a,b)=>cl((t-a)/(b-a)),mix=(a,b,k)=>a+(b-a)*k;
const io=k=>k*k*(3-2*k),out=k=>1-(1-k)**3,inn=k=>k*k*k;
const wob=(t,t0,f=18,d=6)=>t<t0?0:Math.exp(-(t-t0)*d)*Math.sin((t-t0)*f);
let seed=7;const rnd=()=>(seed=(seed*16807)%2147483647)/2147483647;

const NOISE=`
float h3(vec3 p){p=fract(p*.3183+.1);p*=17.;return fract(p.x*p.y*p.z*(p.x+p.y+p.z));}
float n3(vec3 x){vec3 i=floor(x),f=fract(x);f=f*f*f*(f*(f*6.-15.)+10.);
 return mix(mix(mix(h3(i),h3(i+vec3(1,0,0)),f.x),mix(h3(i+vec3(0,1,0)),h3(i+vec3(1,1,0)),f.x),f.y),mix(mix(h3(i+vec3(0,0,1)),h3(i+vec3(1,0,1)),f.x),mix(h3(i+vec3(0,1,1)),h3(i+vec3(1,1,1)),f.x),f.y),f.z);}
vec3 hot(float h){return mix(mix(vec3(.3,.012,0.),vec3(1.,.17,.01),smoothstep(.0,.6,h)),vec3(1.,.42,.085),smoothstep(.55,1.,h))*h*h*1.25;}
vec2 rippl(vec2 q,float t){vec2 g=vec2(0.),d=vec2(.8,.6);float f=1.,A=.5;for(int i=0;i<5;i++){g+=d*cos(dot(q,d)*f+t*(.8+.4*f)+sin(q.y*.6*f+q.x*.35+t*.7)*1.3)*A;d=mat2(-.74,.67,-.67,-.74)*d;f*=1.42;A*=.8;}return g;}`;

// Polished metal that can glow, ripple like a liquid and be only partly poured.
function metal(u){
  const m=new THREE.MeshPhysicalMaterial({color:0xffffff,metalness:1,roughness:.2,side:THREE.DoubleSide,envMapIntensity:1});
  m.onBeforeCompile=s=>{Object.assign(s.uniforms,u);
    s.vertexShader=s.vertexShader.replace('#include <common>','#include <common>\nvarying vec3 vP;').replace('#include <begin_vertex>','#include <begin_vertex>\nvP=position;');
    s.fragmentShader=s.fragmentShader.replace('#include <common>',`#include <common>
varying vec3 vP;uniform sampler2D uMap;uniform vec4 uBox;uniform vec3 uTint;uniform float uT,uF,uS,uE,uFlow,uHeat,uSheen;float H;${NOISE}`)
    .replace('#include <clipping_planes_fragment>',`
 float a=uFlow>.5?texture2D(uMap,(vP.xy-uBox.xy)/uBox.zw).r:0.;
 float rip=(n3(vec3(vP.xy*.9,uT*3.))-.5)*.1;
 if(uFlow>.5&&a+rip>uF)discard;
 float d=length(vP.xy-vec2(${X(RC[0]).toFixed(1)},${Y(RC[1]).toFixed(1)}));
 if(uFlow>.5){
  float melt=smoothstep(0.,.55,uT-d*.011);
  float cool=1.-smoothstep(.12,1.55,uT-mix(uS,uE,a));
  H=uFlow>1.5?uHeat:uT<2.5?melt:cool;
  if(uF<1.05)H=max(H,smoothstep(.14,0.,uF-a-rip));
 }else H=uHeat;
 if(!gl_FrontFacing&&uFlow>.5&&uF<1.05)H=1.;`)
    .replace('#include <color_fragment>','#include <color_fragment>\n diffuseColor.rgb=mix(uTint,vec3(1.,.36,.1),H*.85);')
    .replace('#include <roughnessmap_fragment>','#include <roughnessmap_fragment>\n roughnessFactor=mix(.17+.1*n3(vP*vec3(.5,5.,1.)),.1,H);')
    .replace('#include <normal_fragment_maps>',`#include <normal_fragment_maps>
 vec2 w=rippl(vP.xy*.5,uT*2.),w2=rippl(vP.xy*.085+3.,0.);
 normal=normalize(normal+vec3(w*H*.42+w2*.2*(1.-H),0.));`)
    .replace('#include <emissivemap_fragment>',`#include <emissivemap_fragment>
 float fl=clamp(.86+.16*(w.x+w.y),.55,1.15);
 totalEmissiveRadiance+=hot(H*fl*.95);
 float b=(vP.x+vP.y*.45-uSheen)/5.;totalEmissiveRadiance+=vec3(1.,.93,.8)*exp(-b*b)*.75;`);
  };
  return m;
}
const uni=()=>({uMap:{value:null},uBox:{value:new THREE.Vector4(0,0,1,1)},uTint:{value:new THREE.Color(.93,.94,.96)},uT:{value:0},uF:{value:2},uS:{value:0},uE:{value:1},uFlow:{value:0},uHeat:{value:0},uSheen:{value:-999}});

// A dark photo studio with soft boxes: this is what the metal reflects.
function studio(r){
  const s=new THREE.Scene(),box=(x,y,z,w,h,c,i)=>{const m=new THREE.Mesh(new THREE.PlaneGeometry(w,h),new THREE.MeshBasicMaterial({color:new THREE.Color(c).multiplyScalar(i),side:2}));m.position.set(x,y,z);m.lookAt(0,0,0);s.add(m)};
  s.add(new THREE.Mesh(new THREE.SphereGeometry(30,24,16),new THREE.ShaderMaterial({side:1,vertexShader:'varying vec3 v;void main(){v=normalize(position);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',fragmentShader:'varying vec3 v;void main(){float f=smoothstep(-.7,1.,v.z);float g=smoothstep(-.35,.55,v.y);gl_FragColor=vec4(vec3(.03)+vec3(.8,.82,.86)*f*mix(.12,1.25,g),1.);}'})));
  box(-9,9,12,9,5,'#fff',4.5);box(12,3,8,3,14,'#fff4e2',4);box(0,14,-2,16,4,'#fff',5);box(-14,-1,1,2.2,14,'#dfe9ff',5);box(3,-10,9,14,2,'#ffe2b8',1.3);box(9,8,-9,4,8,'#fff',5);
  const g=new THREE.PMREMGenerator(r),e=g.fromScene(s,.025).texture;g.dispose();return e;
}
function extrude(i,depth,bevel,d=PATHS[i]){
  const data=new SVGLoader().parse(`<svg xmlns="http://www.w3.org/2000/svg"><path d="${d}"/></svg>`);
  // drop near-duplicate points: they make spikes in the rounded edge
  const sh=data.paths.flatMap(q=>SVGLoader.createShapes(q)).map(q=>{const o=[];for(const v of q.extractPoints(14).shape)if(!o.length||v.distanceTo(o[o.length-1])>.16)o.push(v);while(o[0].distanceTo(o[o.length-1])<.16)o.pop();return new THREE.Shape(o)});
  let g=new THREE.ExtrudeGeometry(sh,{depth,bevelEnabled:true,bevelThickness:bevel,bevelSize:bevel*.8,bevelOffset:-bevel*.8,bevelSegments:5,curveSegments:16});
  g.scale(1,-1,1);g.translate(-50,43,-depth/2);
  // the mirror turned the faces inside out: swap two corners of each triangle
  if(g.index)g=g.toNonIndexed();
  for(const n of['position','uv']){const a=g.attributes[n],z=a.itemSize,v=a.array;for(let k=0;k<a.count;k+=3)for(let c=0;c<z;c++){const x=v[(k+1)*z+c];v[(k+1)*z+c]=v[(k+2)*z+c];v[(k+2)*z+c]=x}}
  return caps(g);
}
// Rounded edges shaded smooth, front and back faces kept truly flat.
function smooth(g){
  g.computeVertexNormals();const f=g.attributes.normal.clone(),o=toCreasedNormals(g,.75),n=o.attributes.normal,ps=g.userData.cap;
  for(let k=0;k<n.count;k+=3)if(ps[k/3])for(let c=0;c<3;c++)n.setXYZ(k+c,f.getX(k),f.getY(k),f.getZ(k));
  return o;
}
function caps(g){g.computeVertexNormals();const n=g.attributes.normal,c=[];for(let k=0;k<n.count;k+=3)c.push(Math.abs(n.getZ(k))>.999&&Math.abs(n.getZ(k+1))>.999&&Math.abs(n.getZ(k+2))>.999);g.userData.cap=c;return g}
// For every point of a letter: how far along the stream it sits, 0 to 1.
function flowMap(d,bb){
  const e=document.createElementNS('http://www.w3.org/2000/svg','path');e.setAttribute('d',d);const L=e.getTotalLength(),pts=[];
  for(let i=0;i<=80;i++){const q=e.getPointAtLength(L*i/80);pts.push([X(q.x),Y(q.y)])}
  const N=96,a=new Uint16Array(N*N*4);
  for(let j=0;j<N;j++)for(let i=0;i<N;i++){const x=bb.x+bb.z*(i+.5)/N,y=bb.y+bb.w*(j+.5)/N;let b=1e9,k=0;
    pts.forEach((q,n)=>{const c=(q[0]-x)**2+(q[1]-y)**2;if(c<b){b=c;k=n}});a[(j*N+i)*4]=THREE.DataUtils.toHalfFloat(k/80)}
  const t=new THREE.DataTexture(a,N,N,THREE.RGBAFormat,THREE.HalfFloatType);t.minFilter=t.magFilter=THREE.LinearFilter;t.needsUpdate=true;
  return {t,pts};
}

// view: {w,h} pixels, half: half of the visible height in logo units, x,y: shift
// of the logo, plain: no back wall, just the shop's own dark colour
export function create(canvas,view){
  const phone=false;
  const r=new THREE.WebGLRenderer({canvas,antialias:false,preserveDrawingBuffer:true,powerPreference:'high-performance'});
  r.toneMapping=THREE.ACESFilmicToneMapping;r.toneMappingExposure=1.12;
  const sc=new THREE.Scene();sc.background=view.plain?new THREE.Color(view.plain,view.plain,view.plain*1.06):new THREE.Color(0x0a0a0b).multiplyScalar(.8);sc.environment=studio(r);
  const cam=new THREE.PerspectiveCamera(26,1,1,900),logo=new THREE.Group();sc.add(logo);

  // back wall, so the glow has something to fall on
  const wall=new THREE.Mesh(new THREE.PlaneGeometry(600,400),new THREE.ShaderMaterial({uniforms:{g:{value:0},c:{value:new THREE.Vector2()},r:{value:30}},vertexShader:'varying vec2 v;void main(){v=position.xy;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader:`varying vec2 v;uniform float g,r;uniform vec2 c;${NOISE}void main(){float d=length((v-c)*vec2(.8,1.));float n=.85+.3*n3(vec3(v*.12,1.));vec3 k=vec3(.0032,.0032,.0035)+vec3(.009,.0092,.0105)*exp(-dot(v*vec2(.7,1.),v*vec2(.7,1.))/1500.);k+=vec3(.105,.026,.0045)*g*exp(-d*d/(r*r))*n;k+=(h3(vec3(gl_FragCoord.xy,1.))-.5)*.004;gl_FragColor=vec4(k,1.);}`}));
  wall.position.z=-16;wall.material.depthWrite=false;wall.renderOrder=-1;wall.visible=!view.plain;sc.add(wall);

  const parts={};
  for(const i in FLOW){const g=extrude(i,2.6,.42);g.computeBoundingBox();const b=g.boundingBox,u=uni(),bb=new THREE.Vector4(b.min.x,b.min.y,b.max.x-b.min.x,b.max.y-b.min.y),f=flowMap(FLOW[i][0],bb);
    u.uFlow.value=1;u.uMap.value=f.t;u.uBox.value=bb;u.uS.value=FLOW[i][1];u.uE.value=FLOW[i][2];
    const m=new THREE.Mesh(smooth(g),metal(u));logo.add(m);parts[i]={m,u,pts:f.pts,s:FLOW[i][1],e:FLOW[i][2]}}
  const dots=DOTS.map(i=>{const g=extrude(i,2.2,.5),c=DC[i];g.translate(-X(c[0]),-Y(c[1]),0);const u=uni(),m=new THREE.Mesh(smooth(g),metal(u));logo.add(m);return {m,u,c}});

  // the ring: the logo's own outline given a real band, wide at the head and slim at the back
  const ru=uni(),ring=new THREE.Group(),band=g=>{g.translate(-X(RC[0]),-Y(RC[1]),0);const q=g.attributes.position;for(let i=0;i<q.count;i++)q.setZ(i,q.getZ(i)*mix(.5,1.12,io(cl((q.getY(i)+4.5)/9))));return smooth(g)};
  ring.add(new THREE.Mesh(band(extrude(8,5,.45)),metal(ru)));logo.add(ring);
  // the logo's ring is open below; this piece closes it, then melts away and becomes the drop
  const cu=uni(),cg=band(extrude(0,4.7,.3,'M43.9 32.6A5 5 0 0 0 50.7 32.2L49.8 31.6A4.05 4.05 0 0 1 44.7 31.9Z'));cg.computeBoundingBox();{const b=cg.boundingBox;cu.uBox.value.set(b.min.x,b.min.y,b.max.x-b.min.x,b.max.y-b.min.y);
    const a=new Uint16Array(64*4);for(let i=0;i<64;i++)a[i*4]=THREE.DataUtils.toHalfFloat(1-Math.abs(2*(i+.5)/64-1));const t=new THREE.DataTexture(a,64,1,THREE.RGBAFormat,THREE.HalfFloatType);t.minFilter=t.magFilter=THREE.LinearFilter;t.needsUpdate=true;cu.uMap.value=t;cu.uFlow.value=2}
  const closer=new THREE.Mesh(cg,metal(cu));ring.add(closer);
  const gg=new THREE.CylinderGeometry(.68,1,.85,8,1).toNonIndexed();gg.rotateY(Math.PI/8);gg.computeVertexNormals();
  const gem=new THREE.Mesh(gg,new THREE.MeshPhysicalMaterial({color:0x4a0308,roughness:.05,metalness:.1,clearcoat:1,clearcoatRoughness:.02,emissive:0x1c0002,envMapIntensity:1.1}));
  gem.scale.set(2.15,1,2.25);gem.position.set(0,5.35,0);ring.add(gem);

  // liquid heads, drops and sparks
  const ball=new THREE.SphereGeometry(1,20,14),bu=uni();bu.uHeat.value=1;const lm=metal(bu),N=46,drops=new THREE.InstancedMesh(ball,lm,N+14);drops.frustumCulled=false;logo.add(drops);
  const src=[];for(let i=0;i<N;i++){const q=Object.values(parts)[i%11],a=q.pts[Math.floor(rnd()*80)];src.push({a,s:.4+rnd()*.75,d:rnd(),w:(rnd()-.5)*24,z:(rnd()-.5)*16})}
  const SN=phone?46:80,sparks=new THREE.InstancedMesh(new THREE.SphereGeometry(1,6,4),new THREE.MeshBasicMaterial({color:new THREE.Color(5,2.1,.6)}),SN);sparks.frustumCulled=false;logo.add(sparks);
  const sp=Array.from({length:SN},(_,i)=>{const a=rnd()*Math.PI*2,v=10+rnd()*38;return{x:Math.cos(a)*v,y:Math.abs(Math.sin(a))*v*.8+4,z:(rnd()-.3)*26,l:.45+rnd()*.8,s:.09+rnd()*.13}});
  const shock=new THREE.Mesh(new THREE.PlaneGeometry(2,2),new THREE.ShaderMaterial({transparent:true,depthWrite:false,blending:2,uniforms:{k:{value:0}},vertexShader:'varying vec2 v;void main(){v=uv*2.-1.;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',fragmentShader:'varying vec2 v;uniform float k;void main(){float d=length(v);float w=smoothstep(.88,.97,d)*smoothstep(1.,.96,d);gl_FragColor=vec4(vec3(1.4,.75,.3)*w*(1.-k)*(1.-k),1.);}'}));
  shock.rotation.x=-1.22;logo.add(shock);
  const star=new THREE.Mesh(new THREE.PlaneGeometry(2,2),new THREE.ShaderMaterial({transparent:true,depthWrite:false,depthTest:false,blending:2,uniforms:{k:{value:0}},vertexShader:'varying vec2 v;void main(){v=uv*2.-1.;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',fragmentShader:'varying vec2 v;uniform float k;void main(){vec2 a=abs(v);float s=.004/(a.x*a.y+.003)*pow(max(0.,1.-length(v)),2.6);gl_FragColor=vec4(vec3(1.,.95,.86)*s*1.8*k,1.);}'}));logo.add(star);

  const comp=new EffectComposer(r,new THREE.WebGLRenderTarget(4,4,{type:THREE.HalfFloatType,samples:4}));
  comp.addPass(new RenderPass(sc,cam));const bloom=new UnrealBloomPass(new THREE.Vector2(4,4),.42,.55,.92);comp.addPass(bloom);comp.addPass(new OutputPass());

  let dist=200;
  function size(){const {w,h,half,x=0,y=0}=view;r.setPixelRatio(1);r.setSize(w,h,false);comp.setPixelRatio(1);comp.setSize(w,h);cam.aspect=w/h;dist=half/Math.tan(13*Math.PI/180);cam.setViewOffset(w,h,-x*w,-y*h,w,h);cam.updateProjectionMatrix()}
  size();

  const O=new THREE.Object3D(),V=new THREE.Vector3(),UP=new THREE.Vector3(0,1,0);let di=0;
  const drop=(x,y,z,s,vx=0,vy=1,vz=0,st=1)=>{O.position.set(x,y,z);V.set(vx,vy,vz).normalize();O.quaternion.setFromUnitVectors(UP,V);O.scale.set(s/Math.sqrt(st),s*st,s/Math.sqrt(st));O.updateMatrix();drops.setMatrixAt(di++,O.matrix)};

  function render(t){
    di=0;t=Math.min(t,D);
    // while melting, the pour runs backwards
    const back=t<2.5,tv=back?mix(5.9,3.7,io(p(t,.62,1.75))):t;
    for(const i in parts){const q=parts[i],k=p(tv,q.s,q.e);q.u.uT.value=t;q.u.uF.value=k<=0?-1:k>=1?2:k*1.06;q.m.visible=k>0;
      q.m.position.y=(i==3||i==4)?-1.1*wob(t,T):0;
      if(k>0&&k<1){const n=Math.min(79,Math.floor(k*80)),a=q.pts[n],b=q.pts[n+1],s=i>8?.6:1.45;drop(a[0],a[1],.2,s,b[0]-a[0],b[1]-a[1],0,1.35)}
      q.u.uSheen.value=mix(-48,52,io(p(t,6.15,7.3)))}
    // ring path: lift, grow, spin, drip, fall into its seat
    const up=io(p(t,1.0,2.0)),dn=inn(p(t,4.0,T)),a=up*(1-dn),hi=io(p(t,2.75,3.4)),s=1+(1.75-1.2*hi)*a,seat=wob(t,T);
    const hang=Math.sin(p(t,3.65,4.05)*Math.PI/2)*(1-dn);
    const rx=X(RC[0])+3.3*a*(1-hi),ry=Y(RC[1])+(-10+11*hi)*a+2*hang-1.1*seat;
    const rot=mix(0,Math.PI*6,1-Math.pow(1-p(t,1.0,3.9),2.1)*(1+.6*p(t,1,3.9)));
    ring.position.set(rx,ry,6*a);ring.scale.setScalar(s);
    ring.rotation.set((.42*a+.1*seat),t<4.0?rot*(p(t,1,1.3)):0,.1*Math.sin(t*2.2)*a+.09*wob(t,T,22,5));
    const heat=t<2.6?Math.max(.0,io(p(t,0,.5))*(1-io(p(t,1.75,2.6))*.93)):Math.max(.07*(1-p(t,T,5)),.62*Math.exp(-(((t-T-.05)/.32)**2)));
    ru.uT.value=t;ru.uHeat.value=heat;const gold=Math.min(p(t,1.3,2.1),1-io(p(t,T+.7,6.2)));ru.uTint.value.setRGB(mix(.93,1,gold),mix(.94,.73,gold),mix(.96,.36,gold));ru.uSheen.value=mix(-60,70,io(p(t,6.15,7.3)));
    const cf=Math.min(p(t,1.35,2),1-io(p(t,3.0,3.5)));closer.visible=cf>0;cu.uT.value=t;cu.uF.value=cf>=1?2:cf*1.06;cu.uHeat.value=Math.max(heat,io(p(t,2.7,3.1)));cu.uTint.value.copy(ru.uTint.value);
    // drops pulled from the letters into the ring
    for(const q of src){const k=p(t,.72+q.d*.5,1.35+q.d*.62);if(k<=0||k>=1)continue;const e=k*k*(1.6-.6*k),h=Math.sin(k*Math.PI),x=mix(q.a[0],rx,e)+q.w*h*.45,y=mix(q.a[1],ry,e)+h*5,dx=rx-q.a[0],dy=ry-q.a[1];
      drop(x,y,q.z*h+6*a*e,q.s*Math.min(1,k*8)*(1-e*.45),dx,dy,0,1+1.1*k)}
    // the one drop that starts the name
    {const f=p(t,2.95,3.4),g=p(t,3.4,3.74),y0=ry-4.6*s;if(f>0&&g<1){const y=g?mix(8.2,Y(47.5),g*g):y0+.4-1.2*f;drop(mix(rx,X(46.6),g),y,mix(6,0,g),1.5*out(f)*(1-.25*g),0,1,0,1+.4*f+.7*g)}
     const w=p(t,3.72,4.05);if(w>0&&w<1)for(let i=0;i<6;i++){const an=i/6*Math.PI*2+.4;drop(X(46.6)+Math.cos(an)*9*w,Y(47.5)+13*w*(1-w)*(1+i%3*.35),Math.sin(an)*7*w,.55*(1-w),Math.cos(an),1-2*w,0,1.3)}}
    // two sparks become the two dots
    dots.forEach((o,n)=>{const [cx,cy]=[X(o.c[0]),Y(o.c[1])],k=back?1-p(t,.7+n*.08,1.4+n*.08):p(t,T+n*.14,T+1+n*.14);o.m.visible=k>0;
      const e=back?io(k):k;o.m.position.set(mix(X(RC[0]),cx,e),mix(Y(RC[1])+3,cy,e*e)+(30-n*9)*e*(1-e),16*Math.sin(e*Math.PI));o.m.rotation.set((1-e)*9,(1-e)*7,(1-e)*8);o.m.scale.setScalar(.45+.55*e*e);
      o.u.uT.value=t;o.u.uHeat.value=back?p(t,.35,.75):1-io(p(t,T+.95,T+2));o.u.uSheen.value=mix(-48,52,io(p(t,6.15,7.3)))-X(o.c[0])-Y(o.c[1])*.45});
    drops.count=di;drops.instanceMatrix.needsUpdate=true;bu.uT.value=t;
    // landing
    const k=p(t,T,T+.9);shock.visible=k>0&&k<1;shock.material.uniforms.k.value=k;shock.position.set(X(RC[0]),Y(33),0);shock.scale.setScalar(5+33*out(k));
    const ts=t-T;sparks.visible=ts>0&&ts<1.4;if(sparks.visible)sp.forEach((q,i)=>{const l=cl(1-ts/q.l),dr=(1-Math.exp(-2.2*ts))/2.2,vy=q.y*Math.exp(-2.2*ts)-34*ts;O.position.set(X(RC[0])+q.x*dr,Y(33)+q.y*dr-17*ts*ts,q.z*dr+2);V.set(q.x*Math.exp(-2.2*ts),vy,0).normalize();O.quaternion.setFromUnitVectors(UP,V);O.scale.set(q.s*l,q.s*l*5,q.s*l);O.updateMatrix();sparks.setMatrixAt(i,O.matrix)}),sparks.instanceMatrix.needsUpdate=true;
    // glint on the stone
    const g1=Math.sin(p(t,3.0,3.5)*Math.PI),g2=Math.sin(p(t,6.95,7.55)*Math.PI),g=Math.max(g1,g2*.8);star.visible=g>.01;star.material.uniforms.k.value=g;star.scale.setScalar(g1>0?11:6);star.position.set(rx+1.8*s,ry+5*s,ring.position.z+5*s);
    // glow on the wall
    const w=wall.material.uniforms,flow=t<2.6?io(p(t,.1,.8))*(1-io(p(t,1.7,2.5))):Math.max(p(t,3.7,4.2)*.45*(1-p(t,4.4,5)),io(p(t,T,5.3))*(1-io(p(t,5.6,7))));
    w.g.value=flow*(.9+.1*Math.sin(t*17)*Math.sin(t*7.3));w.r.value=t<2.6?mix(46,24,p(t,.8,1.8)):mix(20,46,io(p(t,T,5.5)));w.c.value.set(mix(0,rx,.5),0);
    bloom.strength=.3+.3*Math.exp(-(((t-T-.04)/.12)**2));
    // a slow camera, with a small knock when the ring lands
    const c=t/D*Math.PI*2,push=io(p(t,1.1,2.9))*(1-io(p(t,3.7,4.6)));cam.position.set(Math.sin(c)*dist*.06,dist*.03+Math.sin(c*2)*dist*.008+.5*wob(t,T,34,8),dist*(1-.1*push));const pan=7*io(p(t,2.75,3.4))*(1-io(p(t,4.15,4.9)));cam.position.y+=pan;cam.lookAt(0,pan+.25*wob(t,T,30,8),0);
    comp.render();
  }
  return {render,size,r};
}
