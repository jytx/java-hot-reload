import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.Arrays;

/**
 * 独立反编译入口：在服务器上单独起一个 JVM，调用 Arthas 自带的反编译器
 * （com.taobao.arthas.core.util.Decompiler，底层是 CFR）把指定的 .class 文件反编译成源码。
 *
 * 用于生产确认框的差异预览：「服务器当前运行版本」（Arthas dump 落盘的 class）与
 * 「本地新版本」（刚上传的 class）都经本类反编译后再逐行 diff。两端要逐行可比，本类保证两件事：
 *
 * 1. 方法表按「方法名 + 描述符」的字典序重排后再交给 CFR。
 *    Arthas 从运行中的 JVM 取字节码（dump），类若是 agent 挂上去之前加载的，JVM 并没有留着原始
 *    class 文件，而是照内部结构现重建一份，方法表的顺序与源码不同，而且各个 JVM 进程各不相同。
 *    CFR 按方法表顺序输出方法，分析方法的先后还会影响局部变量类型的推断和要不要去加载被引用的类：
 *    同一份代码只因方法顺序不同，反编译出来就能差出上百行。
 * 2. class 放到一个空的临时目录里分析，用完即删。
 *    CFR 找被引用的类，是按相对路径到 class 文件所在目录里去找，不经过 JVM 的 ClassLoader。
 *    上传目录里可能有同包的其它类（一次热更多个类），dump 目录里只有它自己：原地分析的话
 *    一端能读到被引用类的泛型签名、另一端读不到，声明类型就会一端 Map、一端 HashMap。
 *    都放进空目录，两端一律读不到，输出才同构。
 *    临时目录建在 args[1] 指定的位置，而不是 class 文件旁边：dump 落盘的文件属于目标 JVM 的运行用户，
 *    执行反编译的用户不一定能在它旁边建目录。
 *
 * 参数：args[0] = 待反编译的 .class 文件路径；args[1] = 建临时目录的位置（必须可写）；源码输出到标准输出。
 * 退出码：0 成功；1 输入不是有效 class 文件，或反编译没有产出源码；2 参数错误。
 * 用法：java -cp <arthas-core.jar>:<本类所在目录> HrDecompile /tmp/x/X.class /tmp/hotdeploy/A-1
 * 需与 Arthas 3.x / 4.x 的 arthas-core.jar 配合（两版 Decompiler 的入口相同）。
 * 以 JDK 8 字节码发布，重新编译的方式（JDK 8 的 javac）：
 *   javac -cp arthas-core.jar -encoding UTF-8 HrDecompile.java
 */
public class HrDecompile {
    /** class 文件魔数 CAFEBABE */
    private static final int CLASS_MAGIC = 0xCAFEBABE;

    /** 临时目录名的前缀：建在待分析 class 的所在目录下 */
    private static final String WORK_DIR_PREFIX = "hr-decompile-";

    public static void main(String[] args) {
        // 不在 try 里 System.exit：那样 finally 不会执行，临时目录就留在了服务器上
        int exitCode;
        try {
            exitCode = decompile(args);
        } catch (Throwable e) {
            System.err.println("decompile error: " + args[0] + " - " + e);
            exitCode = 1;
        }
        System.exit(exitCode);
    }

    /**
     * 反编译一个 class 文件，源码写到标准输出
     * @param args - 命令行参数：args[0] 是 class 文件路径，args[1] 是建临时目录的位置
     * @return 退出码
     * @throws Exception 读文件、建临时目录等 IO 出错
     */
    private static int decompile(String[] args) throws Exception {
        if (args.length < 2) {
            System.err.println("usage: HrDecompile <class-file> <work-dir>");
            return 2;
        }
        Path classFile = Paths.get(args[0]).toAbsolutePath();
        Path parentDir = Paths.get(args[1]);
        byte[] original = Files.readAllBytes(classFile);
        // 先确认输入确实是 class 文件：Decompiler 对坏输入不报错，只会返回内容为 "null" 的字符串
        if (original.length < 4 || ByteBuffer.wrap(original).getInt() != CLASS_MAGIC) {
            System.err.println("not a class file: " + classFile);
            return 1;
        }
        Path tempDir = Files.createTempDirectory(parentDir, WORK_DIR_PREFIX);
        try {
            Path sortedFile = tempDir.resolve(classFile.getFileName().toString());
            Files.write(sortedFile, sortMethods(original));
            // 不隐藏 unicode、不打印行号注释
            String source = com.taobao.arthas.core.util.Decompiler.decompile(sortedFile.toString(), null, false, false);
            if (source == null || source.trim().isEmpty() || "null".equals(source.trim())) {
                System.err.println("decompile failed: " + classFile);
                return 1;
            }
            System.out.print(source);
            return 0;
        } finally {
            removeQuietly(tempDir.resolve(classFile.getFileName().toString()));
            removeQuietly(tempDir);
        }
    }

    /**
     * 删除一个文件或空目录，失败就算了（临时文件留在上传目录里，不影响结果）
     * @param path - 文件或目录
     */
    private static void removeQuietly(Path path) {
        try {
            Files.deleteIfExists(path);
        } catch (IOException ignored) {
            // 删不掉就算了
        }
    }

    /**
     * 把 class 文件的方法表按「方法名 + 描述符」的字典序重排，其余内容（含常量池、字段表、类属性）原样保留。
     * 各方法在文件里的块只是换了位置，总长度不变；class 文件格式对方法表顺序没有语义要求。
     * 遇到不认识的常量池类型（比本类写的更新的 class 文件格式）就原样返回：这种情况排序不了，
     * 两端的输出是否同构交由运气，但不会因此反编译失败。
     * @param bytes - 原始 class 文件内容
     * @return 重排后的 class 文件内容；解析不了时返回入参本身
     */
    static byte[] sortMethods(byte[] bytes) {
        try {
            ByteBuffer buf = ByteBuffer.wrap(bytes);
            buf.getInt();
            buf.getShort();
            buf.getShort();
            String[] utf8 = readConstantPool(buf);
            buf.getShort();
            buf.getShort();
            buf.getShort();
            skip(buf, 2 * Short.toUnsignedInt(buf.getShort()));
            skipMembers(buf);
            return reorderMethods(buf, utf8, bytes);
        } catch (RuntimeException e) {
            return bytes;
        }
    }

    /**
     * 读完常量池，记下每个 Utf8 常量的内容（方法名、描述符要从这里取）
     * @param buf - 已读到最后一个常量池条目之前
     * @return 下标为常量池序号的 Utf8 内容表，非 Utf8 常量的位置为 null
     * @throws IllegalArgumentException - 遇到不认识的常量类型
     */
    private static String[] readConstantPool(ByteBuffer buf) {
        String[] utf8 = new String[Short.toUnsignedInt(buf.getShort())];
        for (int index = 1; index < utf8.length; index++) {
            int tag = buf.get() & 0xFF;
            if (tag == 1) {
                byte[] content = new byte[Short.toUnsignedInt(buf.getShort())];
                buf.get(content);
                utf8[index] = new String(content, StandardCharsets.UTF_8);
            } else if (tag == 5 || tag == 6) {
                // Long、Double 占两个常量池位置
                buf.getLong();
                index++;
            } else if (tag == 15) {
                // MethodHandle：2 字节 + 1 字节
                buf.getShort();
                buf.get();
            } else if (tag == 3 || tag == 4 || (tag >= 9 && tag <= 12) || tag == 17 || tag == 18) {
                // Integer、Float、三种引用、NameAndType、Dynamic、InvokeDynamic：4 字节
                buf.getInt();
            } else if (tag == 7 || tag == 8 || tag == 16 || tag == 19 || tag == 20) {
                // Class、String、MethodType、Module、Package：2 字节
                buf.getShort();
            } else {
                throw new IllegalArgumentException("unknown constant pool tag " + tag);
            }
        }
        return utf8;
    }

    /**
     * 跳过成员表（字段表或方法表）里的全部成员
     * @param buf - 已读到成员表的数量之前
     */
    private static void skipMembers(ByteBuffer buf) {
        int count = Short.toUnsignedInt(buf.getShort());
        for (int i = 0; i < count; i++) {
            // 访问标志、名称、描述符各 2 字节
            buf.getShort();
            buf.getShort();
            buf.getShort();
            skipAttributes(buf);
        }
    }

    /**
     * 读过一个方法，返回它的排序键（方法名 + 描述符）
     * @param buf - 已读到该方法的起点
     * @param utf8 - 常量池里的 Utf8 内容表
     * @return 排序键
     */
    private static String methodKey(ByteBuffer buf, String[] utf8) {
        // 访问标志
        buf.getShort();
        int nameIndex = Short.toUnsignedInt(buf.getShort());
        int descriptorIndex = Short.toUnsignedInt(buf.getShort());
        skipAttributes(buf);
        return utf8[nameIndex] + utf8[descriptorIndex];
    }

    /**
     * 跳过属性表（每个属性：名称 2 字节、长度 4 字节、内容）
     * @param buf - 已读到属性数量之前
     */
    private static void skipAttributes(ByteBuffer buf) {
        int attributeCount = Short.toUnsignedInt(buf.getShort());
        for (int i = 0; i < attributeCount; i++) {
            buf.getShort();
            skip(buf, buf.getInt());
        }
    }

    /**
     * 跳过指定字节数
     * @param buf - 缓冲区
     * @param length - 字节数
     */
    private static void skip(ByteBuffer buf, long length) {
        buf.position(buf.position() + (int) length);
    }

    /**
     * 重排方法表：记下每个方法块的起点与排序键，按键排序后逐块拷贝回去
     * @param buf - 已读到方法表的数量之前
     * @param utf8 - 常量池里的 Utf8 内容表
     * @param bytes - 原始 class 文件内容
     * @return 重排后的 class 文件内容
     */
    private static byte[] reorderMethods(ByteBuffer buf, String[] utf8, byte[] bytes) {
        int count = Short.toUnsignedInt(buf.getShort());
        int bodyStart = buf.position();
        int[] starts = new int[count];
        String[] keys = new String[count];
        for (int i = 0; i < count; i++) {
            starts[i] = buf.position();
            keys[i] = methodKey(buf, utf8);
        }
        int bodyEnd = buf.position();
        Integer[] order = new Integer[count];
        for (int i = 0; i < count; i++) {
            order[i] = i;
        }
        Arrays.sort(order, (left, right) -> keys[left].compareTo(keys[right]));
        byte[] sorted = bytes.clone();
        int position = bodyStart;
        for (int index : order) {
            int from = starts[index];
            int to = index + 1 < count ? starts[index + 1] : bodyEnd;
            System.arraycopy(bytes, from, sorted, position, to - from);
            position += to - from;
        }
        return sorted;
    }
}
