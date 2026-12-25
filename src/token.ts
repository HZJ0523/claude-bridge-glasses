// 直接运行（npm run token）时打印一个新 token，除此之外不输出任何内容。
import { generateToken } from "./config.ts";

if (import.meta.main) {
  process.stdout.write(generateToken() + "\n");
}
