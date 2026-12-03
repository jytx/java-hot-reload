/**
 * 独立反编译入口：在服务器上单独起一个 JVM，调用 Arthas 自带的反编译器
 * （com.taobao.arthas.core.util.Decompiler）把指定的 .class 文件反编译成源码。
 *
 * 与 jad 命令使用同一个反编译器，因此「服务器当前版本（jad）」与「本地新版本（本类）」
 * 的反编译输出格式一致，逐行 diff 时格式差异可以相互抵消。
 *
 * 参数：args[0] = 待反编译的 .class 文件绝对路径；源码输出到标准输出。
 * 退出码：0 成功；1 输入不是有效 class 文件，或反编译没有产出源码；2 参数错误。
 * 用法：java -cp <arthas-core.jar>:<本类所在目录> HrDecompile /tmp/x/X.class
 * 需与 Arthas 3.x / 4.x 的 arthas-core.jar 配合（两版 Decompiler 源码相同）。
 * 以 JDK 8 字节码发布，重新编译的方式：
 *   javac -cp arthas-core.jar -source 1.8 -target 1.8 -encoding UTF-8 HrDecompile.java
 */
public class HrDecompile {
    /** class 文件魔数 CAFEBABE */
    private static final byte[] CLASS_MAGIC = { (byte) 0xCA, (byte) 0xFE, (byte) 0xBA, (byte) 0xBE };

    public static void main(String[] args) {
        if (args.length < 1) {
            System.err.println("usage: HrDecompile <class-file>");
            System.exit(2);
        }
        String classFile = args[0];
        try {
            // 先确认输入确实是 class 文件：Decompiler 对坏输入不报错，只会返回内容为 "null" 的字符串
            byte[] head = new byte[CLASS_MAGIC.length];
            java.io.FileInputStream in = new java.io.FileInputStream(classFile);
            try {
                if (in.read(head) != head.length || !java.util.Arrays.equals(head, CLASS_MAGIC)) {
                    System.err.println("not a class file: " + classFile);
                    System.exit(1);
                }
            } finally {
                in.close();
            }
            // 与 jad 保持一致：不隐藏 unicode、不打印行号注释
            String source = com.taobao.arthas.core.util.Decompiler.decompile(classFile, null, false, false);
            if (source == null || source.trim().isEmpty() || "null".equals(source.trim())) {
                System.err.println("decompile failed: " + classFile);
                System.exit(1);
            }
            System.out.print(source);
        } catch (Throwable e) {
            System.err.println("decompile error: " + classFile + " - " + e);
            System.exit(1);
        }
    }
}
