import app.qproof.companion.CoinCipher;
import java.nio.file.*; import java.util.*;
public class Check {
  static byte[] hx(String s){byte[] b=new byte[s.length()/2];for(int i=0;i<b.length;i++)b[i]=(byte)Integer.parseInt(s.substring(2*i,2*i+2),16);return b;}
  static String xh(byte[] b){StringBuilder s=new StringBuilder();for(byte x:b)s.append(String.format("%02x",x));return s.toString();}
  public static void main(String[] a) throws Exception {
    java.lang.reflect.Method enc=CoinCipher.class.getDeclaredMethod("sivEncrypt",byte[].class,byte[].class,byte[].class,byte[].class); enc.setAccessible(true);
    byte[] r=(byte[])enc.invoke(null,hx("0100000000000000000000000000000000000000000000000000000000000000"),hx("030000000000000000000000"),new byte[0],new byte[0]);
    boolean rfc=xh(r).equals("07f5f4169bbf55a8400cd47ea6fd400f");
    System.out.println("RFC 8452 vector: "+(rfc?"OK":"MISMATCH "+xh(r)));
    // Cross: read lines "key network random text b64sealed"
    int ok=0;
    for(String line: Files.readAllLines(Paths.get(a[0]))){
      String[] f=line.split("\t");
      byte[] key=hx(f[0]); String net=f[1]; byte[] rnd=hx(f[2]); String text=new String(Base64.getDecoder().decode(f[3]),"UTF-8"); String sealed=f[4];
      String mine=CoinCipher.seal(key,net,text,rnd);
      if(!mine.equals(sealed)) { System.out.println("SEAL MISMATCH len "+text.length()); continue; }
      if(!CoinCipher.open(key,net,sealed).equals(text)) { System.out.println("OPEN MISMATCH"); continue; }
      try { CoinCipher.open(key, net.equals("signet")?"mainnet":"signet", sealed); System.out.println("NET NOT REFUSED"); } catch(CoinCipher.OpenFailed e){}
      byte[] raw=Base64.getDecoder().decode(sealed.substring(5)); raw[raw.length-1]^=1;
      try { CoinCipher.open(key,net,"QPC2:"+Base64.getEncoder().encodeToString(raw)); System.out.println("TAMPER NOT REFUSED"); } catch(CoinCipher.OpenFailed e){}
      ok++;
    }
    int total=Files.readAllLines(Paths.get(a[0])).size();
    System.out.println("Java matched the engine: "+ok+" of "+total);
    if(!rfc||ok!=total) System.exit(1);
    // Java seals, write out for the engine to open
    StringBuilder out=new StringBuilder(); Random rd=new Random(7);
    for(int n: new int[]{0,1,15,16,17,31,32,33,1000,70000}){ byte[] key=new byte[32]; rd.nextBytes(key); byte[] rnd=new byte[44]; rd.nextBytes(rnd); char[] c=new char[n]; for(int i=0;i<n;i++) c[i]=(char)('a'+rd.nextInt(26)); if(n>5) c[3]='é'; String t=new String(c);
      out.append(xh(key)).append('\t').append("testnet4").append('\t').append(Base64.getEncoder().encodeToString(t.getBytes("UTF-8"))).append('\t').append(CoinCipher.seal(key,"testnet4",t,rnd)).append('\n'); }
    Files.write(Paths.get(a[1]), out.toString().getBytes());
  }
}
