package com.kvitbit.pdf

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class KvitbitPdfModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("KvitbitPdf")

    View(KvitbitPdfView::class) {
      Events("onRenderError", "onPageCount")

      Prop("pageIndex") { view: KvitbitPdfView, index: Int ->
        view.setPageIndex(index)
      }

      Prop("pdf") { view: KvitbitPdfView, pdf: String? ->
        view.setPdf(pdf)
      }

      OnViewDestroys { view: KvitbitPdfView ->
        view.dispose()
      }
    }
  }
}
