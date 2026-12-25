// 替身 claude：把收到的参数以 JSON 打印到标准输出（连同环境变量的名字，不含值），向标准错误打印 echo-stderr，退出码 7。
process.stdout.write(JSON.stringify({ args: process.argv.slice(2), env: Object.keys(process.env).sort() }) + "\n");
process.stderr.write("echo-stderr\n");
process.exitCode = 7;
