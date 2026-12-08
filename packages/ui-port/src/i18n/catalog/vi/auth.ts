import type { LocaleSection } from "../../types";
import type { auth as en } from "../en/auth";

/** Screen 02 and ALTCHA bot proof. */
export const auth = {
  "auth.signUp.title": "Tạo tài khoản của bạn",
  "auth.signUp.subtitle": "Miễn phí, không cần thẻ.",
  "auth.signUp.methodPassword": "Dùng mật khẩu",
  "auth.signUp.methodPasskey": "Dùng khóa truy cập",
  "auth.signUp.passwordHint": "Ít nhất 10 ký tự.",
  "auth.signUp.acceptTerms": "Tôi đồng ý với điều khoản dịch vụ và chính sách quyền riêng tư",
  "auth.signUp.submit": "Tạo tài khoản",
  "auth.signUp.haveAccount": "Đã có tài khoản?",
  "auth.signUp.invitationNote": "Bạn sẽ tham gia không gian làm việc mà bạn được mời.",

  "auth.signIn.title": "Đăng nhập vào Kvitbit",
  "auth.signIn.submit": "Đăng nhập",
  "auth.signIn.methodPassword": "Mật khẩu",
  "auth.signIn.methodMagicLink": "Liên kết qua email",
  "auth.signIn.methodPasskey": "Khóa truy cập",
  "auth.signIn.withPasskey": "Đăng nhập bằng khóa truy cập",
  "auth.signIn.withMagicLink": "Gửi cho tôi liên kết đăng nhập qua email",
  "auth.signIn.withPassword": "Đăng nhập bằng mật khẩu",
  "auth.signIn.sendLink": "Gửi liên kết",
  "auth.signIn.forgotPassword": "Quên mật khẩu?",
  "auth.signIn.noAccount": "Mới dùng Kvitbit?",
  "auth.signIn.or": "hoặc",

  "auth.checkEmail.title": "Kiểm tra email của bạn",
  "auth.checkEmail.body":
    "Chúng tôi đã gửi liên kết tới {email}. Hãy mở liên kết trên thiết bị này để tiếp tục.",
  "auth.checkEmail.resend": "Gửi lại email",
  "auth.checkEmail.resendIn": "Bạn có thể gửi lại sau {seconds} giây",
  "auth.checkEmail.resent": "Đã gửi lại email.",
  "auth.checkEmail.wrongEmail": "Sai địa chỉ? Quay lại",

  "auth.link.verifying": "Đang đăng nhập…",
  "auth.link.expired.title": "Liên kết này đã hết hạn",
  "auth.link.expired.body":
    "Mỗi liên kết chỉ dùng được một lần và sẽ hết hạn sau một thời gian. Hãy yêu cầu liên kết mới.",
  "auth.link.sendNew": "Gửi liên kết mới",
  "auth.link.verified": "Email của bạn đã được xác nhận.",

  "auth.resetPassword.title": "Đặt lại mật khẩu",
  "auth.resetPassword.requestBody":
    "Nhập email của bạn, chúng tôi sẽ gửi liên kết đặt lại mật khẩu.",
  "auth.resetPassword.send": "Gửi liên kết đặt lại",
  "auth.resetPassword.newPassword": "Mật khẩu mới",
  "auth.resetPassword.confirmPassword": "Nhập lại mật khẩu mới",
  "auth.resetPassword.submit": "Đặt mật khẩu mới",
  "auth.resetPassword.done": "Mật khẩu của bạn đã được thay đổi. Bạn có thể đăng nhập ngay.",

  "auth.botProof.verifying": "Đang xác minh chống bot",
  "auth.botProof.progress": "Đang xác minh chống bot… {percent} %",
  "auth.botProof.verified": "Đã xác minh chống bot",
  "auth.botProof.failed": "Xác minh chống bot thất bại",

  "auth.passkey.prompt": "Xác nhận bằng vân tay, khuôn mặt hoặc khóa bảo mật.",
  "auth.passkey.unsupported": "Thiết bị này không hỗ trợ khóa truy cập.",
  "auth.genericError": "Đăng nhập thất bại. Hãy kiểm tra thông tin rồi thử lại.",
} as const satisfies LocaleSection<"vi", typeof en>;
