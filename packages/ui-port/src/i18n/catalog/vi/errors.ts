import type { LocaleSection } from "../../types";
import type { errors as en } from "../en/errors";

/** Generic `UiError` copy (banners, toasts, error pages). */
export const errors = {
  "error.network": "Không thể kết nối tới Kvitbit. Kiểm tra kết nối mạng rồi thử lại.",
  "error.offline": "Bạn đang ngoại tuyến.",
  "error.pendingSync": "Hãy đợi đến khi các thay đổi đang chờ được gửi đi rồi thử lại.",
  "error.timeout": "Máy chủ phản hồi quá lâu. Vui lòng thử lại.",
  "error.cancelled": "Yêu cầu đã bị hủy.",
  "error.unknown": "Đã xảy ra lỗi từ phía chúng tôi. Vui lòng thử lại.",
  "error.unknownWithId": "Đã xảy ra lỗi từ phía chúng tôi. Mã yêu cầu: {requestId}",
  "error.invalid": "Một số trường cần bạn kiểm tra lại.",
  "error.review.archived": "Liên hệ này đã được lưu trữ.",
  "error.review.issued": "Chứng từ này không còn là bản nháp.",
  "error.review.unknown":
    "Không xem được giá trị. Chọn phiên bản mới nhất để giữ giá trị trên máy chủ.",
  "error.notFound": "Mục này không tồn tại hoặc đã bị xóa.",
  "error.forbidden": "Vai trò của bạn không được phép thực hiện thao tác này.",
  "error.unauthorized.missing": "Vui lòng đăng nhập để tiếp tục.",
  "error.unauthorized.invalid": "Phiên đăng nhập không còn hợp lệ. Vui lòng đăng nhập lại.",
  "error.unauthorized.expired": "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
  "error.unauthorized.credential_not_allowed":
    "Không thể dùng thông tin xác thực này cho thao tác này.",
  "error.unauthorized.reauthentication_required": "Để bảo mật, vui lòng đăng nhập lại.",
  "error.invalidBotProof": "Bước xác minh bạn là người đã hết hạn. Vui lòng thử lại.",
  "error.originRejected": "Yêu cầu đến từ một trang không đáng tin cậy nên đã bị chặn.",
  "error.preconditionFailed": "Người khác đã thay đổi mục này trong lúc bạn đang làm việc.",
  "error.preconditionRequired": "Ứng dụng đã lỗi thời. Hãy tải lại trang rồi thử lại.",
  "error.payloadTooLarge": "Tệp tải lên quá lớn. Giới hạn là {megabytes} MB.",
  "error.rateLimited": "Quá nhiều lần thử. Hãy thử lại sau {seconds} giây.",
  "error.conflict.revision_changed":
    "Người khác đã thay đổi mục này trong lúc bạn đang làm việc. Tải lại để xem phiên bản mới nhất.",
  "error.conflict.document_locked": "Chứng từ này đã bị khóa, không thể chỉnh sửa.",
  "error.conflict.illegal_transition": "Không thể thực hiện thao tác này ở trạng thái hiện tại.",
  "error.conflict.duplicate": "Mục này đã tồn tại.",
  "error.conflict.idempotency_mismatch":
    "Yêu cầu này đã được gửi với dữ liệu khác. Hãy tải lại rồi thử lại.",
  "error.unavailable.company_registry":
    "Sổ đăng ký doanh nghiệp ARES không phản hồi. Bạn có thể tự điền thông tin.",
  "error.unavailable.exchange_rates": "Tỷ giá của CNB hiện không khả dụng.",
  "error.unavailable.blob_storage": "Kho lưu trữ tệp hiện không khả dụng. Hãy thử lại sau.",
  "error.unavailable.database": "Kvitbit tạm thời không khả dụng. Hãy thử lại sau giây lát.",
  "error.unavailable.address_book": "Không thể truy cập sổ địa chỉ. Hãy thử lại sau giây lát.",
  "error.unavailable.retryIn": "Hãy thử lại sau {seconds} giây.",
  "error.staleRevision.title": "Trang này đã lỗi thời",
  "error.staleRevision.body":
    "Người khác đã lưu thay đổi. Hãy tải lại để tiếp tục từ phiên bản mới nhất, sau đó áp dụng lại các chỉnh sửa của bạn.",
} as const satisfies LocaleSection<"vi", typeof en>;
