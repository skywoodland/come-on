import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "come-on",
    short_name: "come-on",
    description: "함정과 몬스터의 연계가 주인공인 미니 로그라이트 디펜스",
    start_url: "/",
    display: "fullscreen",
    orientation: "landscape",
    background_color: "#0a0a0c",
    theme_color: "#0a0a0c",
    icons: [{ src: "/favicon.ico", sizes: "any", type: "image/x-icon" }],
  };
}
