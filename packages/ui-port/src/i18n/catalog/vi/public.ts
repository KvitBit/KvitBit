import type { LocaleSection } from "../../types";
import type { publicScreens as en } from "../en/public";

/** Screens 01-05: landing, legal, auth, /android, error pages, share link, MCP consent, invitation. */
export const publicScreens = {
  "public.mcp.title": "Tài liệu MCP của Kvitbit",
  "public.mcp.remote": "MCP từ xa",
  "public.mcp.connect":
    "Kết nối ứng dụng khách MCP của bạn với /mcp trên trang này qua Streamable HTTP. Siêu dữ liệu tài nguyên được bảo vệ của OAuth cho biết máy chủ ủy quyền và các phạm vi bạn có thể yêu cầu. Mỗi thao tác trong không gian làm việc cũng kiểm tra vai trò của bạn.",
  "public.mcp.oauth": "Siêu dữ liệu tài nguyên được bảo vệ của OAuth",
  "public.mcp.serverCard": "Thẻ máy chủ MCP",
  "public.mcp.scopes": "Phạm vi OAuth",
  "public.mcp.tools": "Công cụ từ xa",
  "public.mcp.resources": "Tài nguyên từ xa",
  "public.mcp.other": "Các tùy chọn tích hợp khác",
  "public.mcp.rest": "Tài liệu REST API",
  "public.mcp.markdown": "Phiên bản Markdown của trang này",
  "public.mcp.browser":
    "Trình duyệt hỗ trợ WebMCP có thể đọc thông tin trang web và trang hiện tại, mở các trang công khai và liệt kê các khả năng MCP từ xa.",
  "public.mcp.workspace":
    "Trong không gian làm việc đang hoạt động, người dùng đã đăng nhập có thể đọc không gian làm việc, chứng từ, liên hệ, chi phí và báo cáo, cũng như tra cứu công ty trong ARES. Công cụ tạo bản nháp lưu một hóa đơn chưa phát hành và mở trình chỉnh sửa để bạn xem lại.",
  "public.landing.documentTitle": "Lập hóa đơn cho chuyên gia IT tại Séc",
  "public.landing.title": "Lập hóa đơn cho người làm tự do và doanh nghiệp nhỏ tại Séc",
  "public.landing.subtitle":
    "Phát hành hóa đơn hợp lệ chỉ trong vài giây từ máy tính, điện thoại hoặc trợ lý AI.",
  "public.landing.cta.signUp": "Bắt đầu miễn phí",
  "public.landing.cta.signIn": "Tôi đã có tài khoản",
  "public.landing.feature.compliance.title": "Tuân thủ quy định Séc và EU",
  "public.landing.feature.compliance.body":
    "Cả ba chế độ thuế, ghi chú theo luật định, hóa đơn điều chỉnh và chứng từ thuế cho khoản thanh toán.",
  "public.landing.feature.ares.title": "Tra cứu ARES",
  "public.landing.feature.ares.body": "Nhập IČO và thông tin công ty sẽ tự động được điền.",
  "public.landing.feature.qr.title": "Thanh toán bằng mã QR",
  "public.landing.feature.qr.body": "QR Platba cho CZK và EPC QR cho EUR trên mọi hóa đơn.",
  "public.landing.feature.fx.title": "Ngoại tệ",
  "public.landing.feature.fx.body":
    "Tỷ giá CNB hằng ngày, áp dụng đúng theo quy định của pháp luật.",
  "public.landing.feature.mobile.title": "Ưu tiên điện thoại",
  "public.landing.feature.mobile.body":
    "Chụp biên lai, gửi hóa đơn và ghi nhận thanh toán mọi lúc mọi nơi.",
  "public.landing.feature.mcp.title": "Hoạt động cùng trợ lý AI",
  "public.landing.feature.mcp.body":
    "Kết nối Claude hoặc ứng dụng khách MCP khác với đúng những quyền bạn chọn.",
  "public.landing.selfHosted": "Hỗ trợ tự lưu trữ: chạy Kvitbit trên máy chủ của riêng bạn.",
  "public.landing.signUpDisabled":
    "Bản cài đặt này đã tắt đăng ký. Hãy xin lời mời từ người quản lý hệ thống.",
  "public.landing.language": "Ngôn ngữ",

  "public.legal.terms": "Điều khoản dịch vụ",
  "public.legal.privacy": "Chính sách quyền riêng tư",
  "public.legal.cookies": "Cookie",
  "public.legal.loadFailed": "Không thể tải trang này.",
  "public.legal.fallbackLink": "Mở phiên bản đơn giản",
  "public.footer.copyright": "© {year} Kvitbit",

  "public.androidDownload.title": "Kvitbit cho Android",
  "public.androidDownload.subtitle":
    "Cài đặt ứng dụng trực tiếp hoặc dùng Obtainium để luôn được cập nhật.",
  "public.androidDownload.download": "Tải xuống APK",
  "public.androidDownload.version": "Phiên bản {version}",
  "public.androidDownload.size": "Dung lượng {size}",
  "public.androidDownload.checksum": "Mã kiểm tra SHA-256",
  "public.androidDownload.copyChecksum": "Sao chép mã kiểm tra",
  "public.androidDownload.signingCert": "Dấu vân tay chứng chỉ ký",
  "public.androidDownload.obtainium.title": "Cập nhật tự động với Obtainium",
  "public.androidDownload.obtainium.body":
    "Thêm Kvitbit vào Obtainium để nhận bản cập nhật ngay khi phát hành.",
  "public.androidDownload.obtainium.cta": "Thêm vào Obtainium",
  "public.androidDownload.notPublished":
    "Chưa có bản phát hành Android nào. Hãy dùng ứng dụng web di động bên dưới, hoặc thêm Kvitbit vào Obtainium để tự động nhận bản phát hành đầu tiên.",
  "public.androidDownload.releaseFailed":
    "Hiện không lấy được thông tin bản phát hành. Bạn vẫn có thể dùng Obtainium.",

  "public.error.not_found.title": "Không tìm thấy trang",
  "public.error.not_found.body": "Địa chỉ có thể bị nhập sai, hoặc trang đã bị gỡ.",
  "public.error.no_access.title": "Không có quyền truy cập",
  "public.error.no_access.body":
    "Bạn không phải là thành viên của không gian làm việc này, hoặc quyền truy cập của bạn đã bị gỡ.",
  "public.error.no_access.switch": "Chuyển không gian làm việc",
  "public.error.server.title": "Đã xảy ra lỗi",
  "public.error.server.body": "Chúng tôi không thể hoàn tất yêu cầu của bạn. Vui lòng thử lại.",
  "public.error.server.requestId": "Mã yêu cầu: {requestId}",
  "public.error.offline.title": "Bạn đang ngoại tuyến",
  "public.error.offline.body": "Hãy kết nối Internet để tiếp tục.",

  "share.view.title": "{kind} {number}",
  "share.view.from": "Từ {issuer}",
  "share.view.amountDue": "Số tiền phải trả",
  "share.view.dueOn": "Hạn thanh toán {date}",
  "share.view.issuedOn": "Phát hành {date}",
  "share.view.payWithQr": "Thanh toán bằng mã QR",
  "share.view.scanHint": "Quét mã bằng ứng dụng ngân hàng của bạn.",
  "share.view.bankDetails": "Thông tin thanh toán",
  "share.view.copyIban": "Sao chép IBAN",
  "share.view.copyVs": "Sao chép ký hiệu biến số",
  "share.view.copyAmount": "Sao chép số tiền",
  "share.view.notTaxDocument": "Đây là hóa đơn chiếu lệ, không phải chứng từ thuế.",
  "share.view.creditNoteFor": "Hóa đơn điều chỉnh cho chứng từ {number}",
  "share.view.paidThanks": "Đã thanh toán. Cảm ơn bạn!",
  "share.view.cancelled": "Chứng từ này đã bị hủy.",
  "share.view.gone.title": "Liên kết này không còn khả dụng",
  "share.view.gone.body": "Hãy đề nghị người gửi cung cấp liên kết mới.",
  "share.view.language": "Ngôn ngữ chứng từ",
  "share.view.downloadFailed": "Không thể tải xuống PDF. Hãy thử lại.",
  "share.view.issuerPreview": "Bạn đang xem chứng từ của chính mình. Lượt xem không được tính.",
  "share.view.poweredBy": "Được gửi qua Kvitbit",

  "mcp.consent.title": "{client} muốn truy cập Kvitbit",
  "mcp.consent.redirectHost": "Sau khi chấp thuận, bạn sẽ quay lại {host}.",
  "mcp.consent.workspace": "Không gian làm việc",
  "mcp.consent.pickWorkspace": "Chọn không gian làm việc mà ứng dụng này được phép dùng",
  "mcp.consent.permissions": "Quyền",
  "mcp.consent.approve": "Cho phép truy cập",
  "mcp.consent.deny": "Từ chối",
  "mcp.consent.noWorkspace": "Hãy tạo không gian làm việc trước.",
  "mcp.consent.roleCannotGrant":
    "Vai trò của bạn ở đây không thể cấp những quyền mà ứng dụng này yêu cầu.",
  "mcp.consent.accountantReadOnly": "Với vai trò kế toán, bạn chỉ có thể cấp quyền đọc.",
  "mcp.consent.unknownRedirect":
    "Địa chỉ quay lại của ứng dụng này chưa được đăng ký. Không thể cấp quyền truy cập.",
  "mcp.consent.revokeHint":
    "Bạn có thể thu hồi quyền truy cập bất cứ lúc nào trong Cài đặt, Ứng dụng đã kết nối.",
  "mcp.consent.expired": "Yêu cầu này đã hết hạn. Hãy bắt đầu kết nối lại từ ứng dụng.",

  "invitation.landing.title": "Tham gia {workspace}",
  "invitation.landing.body": "{inviter} đã mời bạn tham gia {workspace} với vai trò {role}.",
  "invitation.landing.accept": "Chấp nhận lời mời",
  "invitation.landing.signInToAccept": "Đăng nhập để chấp nhận",
  "invitation.landing.signUpToAccept": "Tạo tài khoản để chấp nhận",
  "invitation.landing.wrongAccount":
    "Lời mời này được gửi đến {email}. Hãy đăng nhập bằng địa chỉ đó để chấp nhận.",
  "invitation.landing.expired": "Lời mời này đã hết hạn. Hãy xin một lời mời mới.",
  "invitation.landing.revoked": "Lời mời này đã bị thu hồi.",
  "invitation.landing.accepted": "Lời mời này đã được chấp nhận trước đó.",
  "invitation.landing.open": "Mở không gian làm việc",
  "invitation.landing.notFound": "Lời mời này không tồn tại.",
} as const satisfies LocaleSection<"vi", typeof en>;
