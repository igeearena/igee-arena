"use strict";

document.addEventListener("DOMContentLoaded", () => {
  const supabase = window.igeeSupabase;

  if (!supabase) {
    alert("Supabase is not initialized. Please refresh the page.");
    return;
  }

  // Registration form fields
  const form = document.getElementById("registrationForm");
  const fullNameInput = document.getElementById("fullName");
  const gameNameInput = document.getElementById("gameName");
  const phoneInput = document.getElementById("phone");
  const countryInput = document.getElementById("country");
  const phonePrefix = document.getElementById("phonePrefix");
  const phoneHelp = document.getElementById("phoneHelp");
  const emailInput = document.getElementById("email");
  const passwordInput = document.getElementById("password");
  const confirmPasswordInput = document.getElementById("confirmPassword");
  const pictureInput = document.getElementById("profilePicture");

  if (
    !form ||
    !fullNameInput ||
    !gameNameInput ||
    !phoneInput ||
    !countryInput ||
    !phonePrefix ||
    !emailInput ||
    !passwordInput ||
    !confirmPasswordInput
  ) {
    console.error("One or more registration form fields are missing.");
    alert("The registration form could not be loaded correctly.");
    return;
  }

  let pendingUser = null;
  let pendingPicture = null;
  let redirecting = false;

  // Registration message
  const message = document.createElement("p");
  message.id = "registrationMessage";
  message.setAttribute("role", "status");
  message.setAttribute("aria-live", "polite");
  message.style.cssText =
    "margin:15px 0;padding:12px;border-radius:8px;" +
    "display:none;font-size:14px;";

  form.appendChild(message);

  // Email OTP section
  const otpSection = document.createElement("div");
  otpSection.id = "emailOtpSection";
  otpSection.style.cssText =
    "display:none;margin-top:20px;padding:18px;" +
    "border:1px solid #8b5cf6;border-radius:12px;";

  otpSection.innerHTML = `
    <h3 style="color:#fff;margin-bottom:10px;">
      Verify your email
    </h3>

    <p style="color:#bbb;margin-bottom:14px;">
      Enter the six-digit code sent to your email address.
    </p>

    <input
      id="emailOtp"
      type="text"
      inputmode="numeric"
      autocomplete="one-time-code"
      maxlength="6"
      placeholder="Enter 6-digit code"
      aria-label="Six-digit email verification code"
      style="width:100%;padding:14px;border-radius:8px;margin-bottom:12px;"
    >

    <button
      type="button"
      id="verifyEmailOtp"
      style="width:100%;padding:14px;border:0;border-radius:8px;
      background:#8b5cf6;color:white;font-weight:bold;"
    >
      VERIFY EMAIL
    </button>

    <button
      type="button"
      id="resendEmailOtp"
      style="width:100%;padding:12px;margin-top:10px;
      background:transparent;color:#aaa;border:1px solid #555;
      border-radius:8px;"
    >
      RESEND CODE
    </button>
  `;

  form.appendChild(otpSection);

  const verifyButton = document.getElementById("verifyEmailOtp");
  const resendButton = document.getElementById("resendEmailOtp");
  const otpInput = document.getElementById("emailOtp");

  // Display messages
  function showMessage(text, type = "error") {
    message.textContent = text;
    message.style.display = "block";

    if (type === "success") {
      message.style.color = "#4ade80";
      message.style.background = "rgba(74,222,128,0.10)";
    } else if (type === "warning") {
      message.style.color = "#fbbf24";
      message.style.background = "rgba(251,191,36,0.10)";
    } else {
      message.style.color = "#f87171";
      message.style.background = "rgba(248,113,113,0.10)";
    }
  }

  // Button loading state
  function setButtonLoading(button, loading, normalText) {
    if (!button) return;

    button.disabled = loading;
    button.textContent = loading ? "PLEASE WAIT..." : normalText;
    button.style.opacity = loading ? "0.6" : "1";
  }

  // Supported launch countries and their national number lengths.
  const supportedCountries = {
    NG: { name: "Nigeria", dial: "+234", digits: 10, example: "8012345678" },
    GH: { name: "Ghana", dial: "+233", digits: 9, example: "241234567" },
    ZA: { name: "South Africa", dial: "+27", digits: 9, example: "821234567" },
    KE: { name: "Kenya", dial: "+254", digits: 9, example: "712345678" }
  };

  function updatePhoneCountry() {
    const country = supportedCountries[countryInput.value] || supportedCountries.NG;
    phonePrefix.textContent = country.dial;
    phoneInput.placeholder = country.example;
    phoneInput.maxLength = country.digits;
    phoneInput.pattern = "[0-9]{" + country.digits + "}";
    if (phoneHelp) {
      phoneHelp.textContent = "Enter " + country.digits +
        " digits without the leading 0. Country calling code: " + country.dial + ".";
    }
    phoneInput.value = "";
  }

  countryInput.addEventListener("change", updatePhoneCountry);
  phoneInput.addEventListener("input", () => {
    phoneInput.setCustomValidity("");
  });
  updatePhoneCountry();

  function getPhoneNumber() {
    const country = supportedCountries[countryInput.value];
    if (!country) throw new Error("Please select a supported country.");
    const digits = phoneInput.value.replace(/\\D/g, "");
    if (digits.length !== country.digits || digits.startsWith("0")) {
      throw new Error(
        "Enter a valid " + country.name + " phone number using " +
        country.digits + " digits, without the leading 0."
      );
    }
    return country.dial + digits;
  }

  // Validate selected profile picture
  if (pictureInput) {
    pictureInput.addEventListener("change", () => {
      pendingPicture =
        pictureInput.files && pictureInput.files.length
          ? pictureInput.files[0]
          : null;
    });
  }

  // REGISTER
  form.addEventListener("submit", async (event) => {
    event.preventDefault();

    if (pendingUser) {
      showMessage(
        "Please enter the verification code sent to your email."
      );
      return;
    }

    if (redirecting) return;

    const submitButton = form.querySelector(
      'button[type="submit"], input[type="submit"]'
    );

    const originalButtonText = submitButton
      ? (submitButton.dataset.originalText ||
        submitButton.textContent.trim() ||
        "REGISTER")
      : "REGISTER";

    if (submitButton && !submitButton.dataset.originalText) {
      submitButton.dataset.originalText = originalButtonText;
    }

    try {
      const fullName = fullNameInput.value.trim();
      const gameName = gameNameInput.value.trim();
      const email = emailInput.value.trim().toLowerCase();
      const password = passwordInput.value;
      const confirmPassword = confirmPasswordInput.value;
      const phone = getPhoneNumber();
      const selectedCountry = supportedCountries[countryInput.value];

      if (!fullName || !gameName || !email) {
        throw new Error("Please complete all required fields.");
      }

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw new Error("Please enter a valid email address.");
      }

      if (password.length < 8) {
        throw new Error(
          "Your password must contain at least 8 characters."
        );
      }

      if (password !== confirmPassword) {
        throw new Error("Your passwords do not match.");
      }

      if (
        pendingPicture &&
        !["image/jpeg", "image/png", "image/webp"].includes(
          pendingPicture.type
        )
      ) {
        throw new Error(
          "Profile picture must be JPG, PNG or WEBP."
        );
      }

      if (pendingPicture && pendingPicture.size > 5 * 1024 * 1024) {
        throw new Error(
          "Profile picture must not exceed 5MB."
        );
      }

      // Check phone availability before creating the Auth user.
      // The database unique index remains the final protection against race conditions.
      const { data: phoneAlreadyRegistered, error: phoneCheckError } =
        await supabase.rpc("is_player_phone_registered", {
          p_phone: phone
        });

      if (phoneCheckError) {
        console.error("Phone availability check failed:", phoneCheckError);
        throw new Error(
          "We couldn't verify this phone number right now. Please try again."
        );
      }

      if (phoneAlreadyRegistered === true) {
        phoneInput.setCustomValidity("This phone number has already been used.");
        phoneInput.reportValidity();
        throw new Error(
          "This phone number has already been used by another IGEE ARENA player. Each player must use a different phone number."
        );
      }

      phoneInput.setCustomValidity("");

      setButtonLoading(submitButton, true, originalButtonText);

      showMessage(
        "Creating your IGEE ARENA account...",
        "success"
      );

      const { data, error } = await supabase.auth.signUp({
        email: email,
        password: password,
        options: {
          data: {
            full_name: fullName,
            nickname: gameName,
            phone: phone,
            country_code: countryInput.value,
            country_name: selectedCountry.name,
            dls_game_name: document.getElementById("dlsGameName")?.value.trim() || null,
            efootball_game_name: document.getElementById("efootballGameName")?.value.trim() || null,
            cod_mobile_game_name: document.getElementById("codMobileGameName")?.value.trim() || null,
            free_fire_game_name: document.getElementById("freeFireGameName")?.value.trim() || null,
            pubg_mobile_game_name: document.getElementById("pubgMobileGameName")?.value.trim() || null,
            blood_strike_game_name: document.getElementById("bloodStrikeGameName")?.value.trim() || null
          }
        }
      });

      if (error) throw error;

      if (!data.user) {
        throw new Error(
          "Account creation could not be completed. Please try again."
        );
      }

      // Supabase may return an empty identities array
      // when the email already belongs to an account.
      if (
        Array.isArray(data.user.identities) &&
        data.user.identities.length === 0
      ) {
        throw new Error(
          "An account may already exist with this email. " +
          "Please sign in or use another email address."
        );
      }

      pendingUser = {
        id: data.user.id,
        email: email
      };

      otpSection.style.display = "block";

      showMessage(
        "Registration started! Check your email for the six-digit verification code.",
        "success"
      );

      if (submitButton) {
        submitButton.disabled = true;
      }

      otpSection.scrollIntoView({
        behavior: "smooth",
        block: "center"
      });

      otpInput.focus();

    } catch (error) {
      console.error("Registration error:", error);

      const errorText = String(error && (error.message || error));
      const isDuplicatePhone =
        error?.code === "23505" ||
        /profiles_phone_digits_unique|duplicate key.*phone/i.test(errorText);

      showMessage(
        isDuplicatePhone
          ? "This phone number has already been used by another IGEE ARENA player. Each player must use a different phone number."
          : (error.message || "Registration failed. Please try again.")
      );

      setButtonLoading(
        submitButton,
        false,
        originalButtonText
      );
    }
  });

  // VERIFY EMAIL OTP
  verifyButton.addEventListener("click", async () => {
    if (redirecting) return;

    try {
      if (!pendingUser) {
        throw new Error(
          "Please register before verifying your email."
        );
      }

      const token = otpInput.value.trim();

      if (!/^\d{6}$/.test(token)) {
        throw new Error(
          "Enter the complete six-digit verification code."
        );
      }

      setButtonLoading(
        verifyButton,
        true,
        "VERIFY EMAIL"
      );

      showMessage("Verifying your email...", "success");

      const { data, error } = await supabase.auth.verifyOtp({
        email: pendingUser.email,
        token: token,
        type: "signup"
      });

      if (error) throw error;

      if (!data.user || !data.session) {
        throw new Error(
          "Email verification did not create a login session. " +
          "Please contact support before trying again."
        );
      }

      const user = data.user;

      // Save the selected launch country and international phone number
      // on the player's own profile after email verification.
      const selectedCountry = supportedCountries[countryInput.value];
      const { error: countryProfileError } = await supabase
        .from("profiles")
        .update({
          country_code: countryInput.value,
          country_name: selectedCountry.name,
          dls_game_name: document.getElementById("dlsGameName")?.value.trim() || null,
          efootball_game_name: document.getElementById("efootballGameName")?.value.trim() || null,
          cod_mobile_game_name: document.getElementById("codMobileGameName")?.value.trim() || null,
          free_fire_game_name: document.getElementById("freeFireGameName")?.value.trim() || null,
          pubg_mobile_game_name: document.getElementById("pubgMobileGameName")?.value.trim() || null,
          blood_strike_game_name: document.getElementById("bloodStrikeGameName")?.value.trim() || null
        })
        .eq("id", user.id);

      if (countryProfileError) {
        throw new Error(
          "Your email is verified, but we could not save your country details. " +
          "Please contact support before continuing."
        );
      }

      // The email is now verified and the player has a session.
      // A picture upload problem must not block dashboard access.
      let pictureWarning = "";

      if (pendingPicture) {
        showMessage(
          "Email verified! Uploading your profile picture...",
          "success"
        );

        try {
          const safeName = pendingPicture.name.replace(
            /[^a-zA-Z0-9._-]/g,
            "_"
          );

          const filePath =
            user.id + "/" + Date.now() + "-" + safeName;

          const { error: uploadError } = await supabase.storage
            .from("profile-photos")
            .upload(filePath, pendingPicture, {
              cacheControl: "3600",
              upsert: false,
              contentType: pendingPicture.type
            });

          if (uploadError) throw uploadError;

          const { error: profileError } = await supabase
            .from("profiles")
            .update({
              avatar_path: filePath
            })
            .eq("id", user.id);

          if (profileError) {
            throw profileError;
          }

        } catch (pictureError) {
          console.error(
            "Profile picture upload error:",
            pictureError
          );

          pictureWarning =
            " Your account is verified, but your profile picture " +
            "could not be uploaded. You can add it later.";
        }
      }

      // Keep the verified session and continue to the dashboard.
      redirecting = true;

      showMessage(
        "Congratulations! Your IGEE ARENA account is verified." +
        pictureWarning +
        " Taking you to your dashboard...",
        pictureWarning ? "warning" : "success"
      );

      otpSection.style.display = "none";

      setTimeout(() => {
        window.location.replace("dashboard.html");
      }, 2500);

    } catch (error) {
      console.error("Email verification error:", error);

      showMessage(
        error.message || "Verification failed. Please try again."
      );

      setButtonLoading(
        verifyButton,
        false,
        "VERIFY EMAIL"
      );
    }
  });

  // RESEND OTP
  resendButton.addEventListener("click", async () => {
    if (redirecting) return;

    try {
      if (!pendingUser) {
        throw new Error("Please register first.");
      }

      setButtonLoading(
        resendButton,
        true,
        "RESEND CODE"
      );

      const { error } = await supabase.auth.resend({
        type: "signup",
        email: pendingUser.email
      });

      if (error) throw error;

      otpInput.value = "";

      showMessage(
        "A new verification code has been requested. Please check your email.",
        "success"
      );

    } catch (error) {
      console.error("Resend OTP error:", error);

      showMessage(
        error.message || "Could not resend the verification code."
      );

    } finally {
      setButtonLoading(
        resendButton,
        false,
        "RESEND CODE"
      );
    }
  });
});
